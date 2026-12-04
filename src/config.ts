import { existsSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, resolve } from 'node:path';
import { isPrivateAddress } from './site/safe-fetch.js';
import type { Effort } from './types.js';
import { isValidCron, isValidTimezone } from './util/time.js';
import { parseHttpUrl, snsHostOf } from './util/urls.js';

export interface SegmentDef {
  id: string;
  label: string;
}

export interface Config {
  platform: {
    name: string;
    /** One line used in the AI's house rules, e.g. "a B2B platform for fashion designers…". */
    description: string;
    legalName: string;
    postalAddress: string;
    privacyEmail: string;
  };
  site: {
    url: string;
    /** Hosts the reader may fetch and emails may link to. */
    allowedHosts: string[];
    /** Development only: lets the reader fetch localhost and private addresses over http. */
    allowPrivateFetch: boolean;
    featuresFile: string;
  };
  segments: SegmentDef[];
  mail: {
    from: string;
    replyTo: string | null;
    transport: 'smtp' | 'file';
    smtpUrl: string | null;
    outboxDir: string;
    sesConfigurationSet: string | null;
    sesSnsTopicArn: string | null;
    /** Refuse to send over smtp:// without STARTTLS (true for smtp:// except on this computer). */
    requireTls: boolean;
    /** The mailbox replies arrive in (null: the inbox is off). */
    imap: ImapSettings | null;
  };
  people: {
    approvers: string[];
    reportTo: string[];
    /** Approvers plus TEST_EMAILS: the only addresses a test send may go to. */
    testRecipients: string[];
  };
  web: {
    publicBaseUrl: string;
    host: string;
    port: number;
    adminPassword: string | null;
  };
  tokenSecret: string;
  schedule: {
    timezone: string;
    draftCron: string;
    reportCron: string;
    sendSlotsCron: string;
  };
  rules: {
    approvalTtlHours: number;
    repeatGapWeeks: number;
    minDaysBetweenEmails: number;
    waveFirstPercent: number;
    waveGapMinutes: number;
    sendRatePerSecond: number;
    warmupDailyCaps: number[];
    dailySendCap: number;
    hardBouncePauseRate: number;
    complaintPauseRate: number;
    minWords: number;
    maxWords: number;
    maxEmailBytes: number;
    maxImageBytes: number;
  };
  llm: {
    provider: 'anthropic' | 'offline';
    model: string;
    qaModel: string;
    /** The Claude key from settings or the environment; null lets the SDK look it up itself. */
    apiKey: string | null;
    effort: Effort;
    runBudgetInr: number;
    usdInr: number;
  };
  databasePath: string;
  utm: { source: string; medium: string };
  app: {
    brandColour: string;
    /** File name of the uploaded logo inside the data folder. */
    logoFile: string | null;
    /** Where the database, token secret, setup code, logo and outbox live. */
    dataDir: string;
    /** Passed to Fastify: true behind a proxy like Caddy, 'loopback' by default, or a list of addresses. */
    trustProxy: boolean | string;
  };
}

export interface ImapSettings {
  host: string;
  port: number;
  /** true: TLS from the start (port 993); false: STARTTLS. */
  secure: boolean;
  user: string;
  pass: string;
  folder: string;
}

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(`Configuration problems:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigError';
  }
}

const EMAIL_RE = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/;
const SEGMENT_ID_RE = /^[a-z0-9_]{1,32}$/;
const EFFORTS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

export function isEmail(value: string): boolean {
  return value.length <= 254 && EMAIL_RE.test(value);
}

/** "Name <addr@domain>" or "addr@domain" → "addr@domain" (or null). */
export function addressOf(mailbox: string): string | null {
  const angle = /<([^<>]+)>\s*$/.exec(mailbox.trim());
  const address = (angle?.[1] ?? mailbox).trim();
  return isEmail(address) ? address : null;
}

export function mailFromDomain(cfg: Config): string {
  const address = addressOf(cfg.mail.from) ?? '';
  return address.slice(address.lastIndexOf('@') + 1).toLowerCase();
}

function list(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function unique(values: string[]): string[] {
  return [...new Set(values.map((v) => v.toLowerCase()))];
}

/**
 * Reads settings from environment variables. Every problem is collected and reported
 * by variable name. Values are never echoed, so secrets cannot leak into logs.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const problems: string[] = [];
  const raw = (name: string): string => (env[name] ?? '').trim();
  const text = (name: string, fallback = ''): string => raw(name) || fallback;
  const required = (name: string): string => {
    const v = raw(name);
    if (!v) problems.push(`${name} is required`);
    return v;
  };
  const int = (name: string, fallback: number, min: number, max: number): number => {
    const v = raw(name);
    if (!v) return fallback;
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max) {
      problems.push(`${name} must be a whole number from ${min} to ${max}`);
      return fallback;
    }
    return n;
  };
  const rate = (name: string, fallback: number): number => {
    const v = raw(name);
    if (!v) return fallback;
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0 || n >= 1) {
      problems.push(`${name} must be a fraction between 0 and 1, e.g. 0.02 for 2%`);
      return fallback;
    }
    return n;
  };
  const bool = (name: string): boolean => ['1', 'true', 'yes'].includes(raw(name).toLowerCase());
  const emails = (name: string, values: string[]): string[] => {
    for (const v of values) if (!isEmail(v)) problems.push(`${name} has an entry that is not an email address`);
    return values;
  };

  // Platform and footer ------------------------------------------------------
  const platform = {
    name: required('PLATFORM_NAME'),
    description: required('PLATFORM_DESCRIPTION'),
    legalName: required('COMPANY_LEGAL_NAME'),
    postalAddress: required('POSTAL_ADDRESS'),
    privacyEmail: required('PRIVACY_EMAIL'),
  };
  if (platform.privacyEmail && !isEmail(platform.privacyEmail)) {
    problems.push('PRIVACY_EMAIL must be an email address');
  }

  // Website ------------------------------------------------------------------
  const siteUrlRaw = required('SITE_URL');
  const siteUrl = siteUrlRaw ? parseHttpUrl(siteUrlRaw) : null;
  if (siteUrlRaw && !siteUrl) problems.push('SITE_URL must be an http(s) address');
  const allowPrivateFetch = bool('ALLOW_PRIVATE_FETCH');
  if (siteUrl && siteUrl.protocol !== 'https:' && !allowPrivateFetch) {
    problems.push('SITE_URL must use https (http is allowed only with ALLOW_PRIVATE_FETCH=true for local testing)');
  }
  const allowedHosts = unique([...(siteUrl ? [siteUrl.hostname] : []), ...list(env.SITE_ALLOWED_HOSTS)]);

  // Segments -----------------------------------------------------------------
  const segments: SegmentDef[] = [];
  const segmentsRaw = text(
    'SEGMENTS',
    'fashion=Fashion designers and labels;film_ott=Costume teams in film and OTT',
  );
  for (const part of segmentsRaw.split(';').map((s) => s.trim()).filter(Boolean)) {
    const eq = part.indexOf('=');
    const id = (eq === -1 ? part : part.slice(0, eq)).trim();
    const label = (eq === -1 ? part : part.slice(eq + 1)).trim();
    if (!SEGMENT_ID_RE.test(id) || !label) {
      problems.push('SEGMENTS must look like "fashion=Fashion designers;film_ott=Film and OTT costume teams"');
      continue;
    }
    if (segments.some((s) => s.id === id)) problems.push(`SEGMENTS lists "${id}" twice`);
    segments.push({ id, label });
  }
  if (segments.length === 0) problems.push('SEGMENTS needs at least one segment');

  // Mail ---------------------------------------------------------------------
  const from = required('MAIL_FROM');
  if (from && !addressOf(from)) problems.push('MAIL_FROM must be "Name <address@domain>" or an address');
  const replyTo = raw('MAIL_REPLY_TO') || null;
  if (replyTo && !addressOf(replyTo)) problems.push('MAIL_REPLY_TO must be an email address');
  const transportRaw = text('MAIL_TRANSPORT', 'file');
  if (transportRaw !== 'smtp' && transportRaw !== 'file') problems.push('MAIL_TRANSPORT must be "smtp" or "file"');
  const transport: 'smtp' | 'file' = transportRaw === 'smtp' ? 'smtp' : 'file';
  const smtpUrl = raw('SMTP_URL') || null;
  if (transport === 'smtp') {
    if (!smtpUrl) problems.push('SMTP_URL is required when MAIL_TRANSPORT=smtp');
    else if (!/^smtps?:\/\//i.test(smtpUrl)) problems.push('SMTP_URL must start with smtp:// or smtps://');
  }
  const requireTls = smtpUrl !== null && /^smtp:\/\//i.test(smtpUrl) && raw('SMTP_REQUIRE_TLS').toLowerCase() !== 'false' && !isLoopbackSmtp(smtpUrl);
  const imap = imapSettings(env, problems);
  const snsTopicArn = raw('SES_SNS_TOPIC_ARN') || null;
  if (snsTopicArn && !snsHostOf(snsTopicArn)) {
    problems.push('SES_SNS_TOPIC_ARN must be an SNS topic ARN, like arn:aws:sns:ap-south-1:123456789012:ses-events');
  }

  // People -------------------------------------------------------------------
  const approvers = unique(emails('APPROVER_EMAILS', list(env.APPROVER_EMAILS)));
  if (approvers.length === 0) problems.push('APPROVER_EMAILS needs at least one address');
  const reportTo = unique(emails('REPORT_EMAILS', list(env.REPORT_EMAILS)));
  const testExtra = unique(emails('TEST_EMAILS', list(env.TEST_EMAILS)));

  // Web ----------------------------------------------------------------------
  const publicBaseRaw = text('PUBLIC_BASE_URL', 'http://localhost:8787');
  const publicBase = parseHttpUrl(publicBaseRaw);
  if (!publicBase) problems.push('PUBLIC_BASE_URL must be an http(s) address');
  else if (transport === 'smtp') {
    // Every real email carries unsubscribe and click links on this address.
    const why = raw('PUBLIC_BASE_URL') ? publicBaseUrlProblem(publicBaseRaw) : 'it is not set, and the default is this computer';
    if (why) problems.push(`PUBLIC_BASE_URL must be the public https address of the web server when MAIL_TRANSPORT=smtp: ${why}`);
  }
  const adminPassword = raw('ADMIN_PASSWORD') || null;
  if (adminPassword && adminPassword.length < 12) problems.push('ADMIN_PASSWORD must be at least 12 characters');
  const tokenSecret = required('TOKEN_SECRET');
  if (tokenSecret && tokenSecret.length < 32) problems.push('TOKEN_SECRET must be at least 32 characters');

  // Schedule -----------------------------------------------------------------
  const timezone = text('TIMEZONE', 'Asia/Kolkata');
  if (!isValidTimezone(timezone)) problems.push('TIMEZONE must be an IANA zone such as Asia/Kolkata');
  const cron = (name: string, fallback: string): string => {
    const v = text(name, fallback);
    if (isValidTimezone(timezone) && !isValidCron(v, timezone)) problems.push(`${name} is not a valid cron pattern`);
    return v;
  };

  // Rules --------------------------------------------------------------------
  const warmupRaw = text('WARMUP_DAILY_CAPS', '200,300,500,1000');
  const warmupDailyCaps = list(warmupRaw).map(Number);
  if (warmupDailyCaps.some((n) => !Number.isInteger(n) || n < 1)) {
    problems.push('WARMUP_DAILY_CAPS must be whole numbers separated by commas, e.g. 200,300,500,1000');
  }
  const minWords = int('MIN_WORDS', 120, 20, 1000);
  const maxWords = int('MAX_WORDS', 180, 20, 2000);
  if (maxWords < minWords) problems.push('MAX_WORDS must not be smaller than MIN_WORDS');

  // AI -----------------------------------------------------------------------
  const providerRaw = text('LLM_PROVIDER', 'anthropic');
  if (providerRaw !== 'anthropic' && providerRaw !== 'offline') {
    problems.push('LLM_PROVIDER must be "anthropic" or "offline"');
  }
  const effortRaw = text('LLM_EFFORT', 'medium') as Effort;
  if (!EFFORTS.includes(effortRaw)) problems.push(`LLM_EFFORT must be one of ${EFFORTS.join(', ')}`);
  const model = text('LLM_MODEL', 'claude-opus-5-5');

  const cfg: Config = {
    platform,
    site: {
      url: siteUrl ? siteUrl.toString() : '',
      allowedHosts,
      allowPrivateFetch,
      featuresFile: resolve(text('FEATURES_FILE', 'config/features.yaml')),
    },
    segments,
    mail: {
      from,
      replyTo,
      transport,
      smtpUrl,
      outboxDir: resolve(text('OUTBOX_DIR', 'data/outbox')),
      sesConfigurationSet: raw('SES_CONFIGURATION_SET') || null,
      sesSnsTopicArn: snsTopicArn,
      requireTls,
      imap,
    },
    people: {
      approvers,
      reportTo: reportTo.length > 0 ? reportTo : approvers,
      testRecipients: unique([...approvers, ...testExtra]),
    },
    web: {
      publicBaseUrl: publicBase ? publicBase.toString().replace(/\/+$/, '') : '',
      host: text('HOST', '127.0.0.1'),
      port: int('PORT', 8787, 1, 65535),
      adminPassword,
    },
    tokenSecret,
    schedule: {
      timezone,
      draftCron: cron('DRAFT_CRON', '0 10 * * 1'),
      reportCron: cron('REPORT_CRON', '0 9 * * 1'),
      sendSlotsCron: cron('SEND_SLOTS_CRON', '0 11 * * 2-4'),
    },
    rules: {
      approvalTtlHours: int('APPROVAL_TTL_HOURS', 72, 1, 24 * 14),
      repeatGapWeeks: int('REPEAT_GAP_WEEKS', 8, 0, 104),
      // Never more than one email a week per person: the rule allows a longer gap, never a shorter one.
      minDaysBetweenEmails: int('MIN_DAYS_BETWEEN_EMAILS', 7, 7, 90),
      waveFirstPercent: int('WAVE_FIRST_PERCENT', 10, 1, 100),
      waveGapMinutes: int('WAVE_GAP_MINUTES', 120, 0, 24 * 60),
      sendRatePerSecond: int('SEND_RATE_PER_SECOND', 5, 1, 100),
      warmupDailyCaps: warmupDailyCaps.filter((n) => Number.isInteger(n) && n > 0),
      dailySendCap: int('DAILY_SEND_CAP', 5000, 1, 1_000_000),
      hardBouncePauseRate: rate('HARD_BOUNCE_PAUSE_RATE', 0.02),
      complaintPauseRate: rate('COMPLAINT_PAUSE_RATE', 0.001),
      minWords,
      maxWords,
      maxEmailBytes: int('MAX_EMAIL_BYTES', 100_000, 10_000, 1_000_000),
      maxImageBytes: int('MAX_IMAGE_BYTES', 400_000, 10_000, 10_000_000),
    },
    llm: {
      provider: providerRaw === 'offline' ? 'offline' : 'anthropic',
      model,
      qaModel: text('LLM_QA_MODEL', model),
      apiKey: raw('ANTHROPIC_API_KEY') || null,
      effort: EFFORTS.includes(effortRaw) ? effortRaw : 'medium',
      runBudgetInr: int('LLM_RUN_BUDGET_INR', 150, 1, 100_000),
      usdInr: Number(text('USD_INR', '93')) > 0 ? Number(text('USD_INR', '93')) : 93,
    },
    databasePath: raw('DATABASE_PATH') === ':memory:' ? ':memory:' : resolve(text('DATABASE_PATH', 'data/outreach.db')),
    utm: { source: text('UTM_SOURCE', 'feature-email'), medium: text('UTM_MEDIUM', 'email') },
    app: {
      brandColour: /^#[0-9a-fA-F]{6}$/.test(raw('BRAND_COLOUR')) ? raw('BRAND_COLOUR') : '#5B4CDB',
      logoFile: raw('LOGO_FILE') || null,
      dataDir: resolve(text('DATA_DIR', raw('DATABASE_PATH') && raw('DATABASE_PATH') !== ':memory:' ? dirname(resolve(raw('DATABASE_PATH'))) : 'data')),
      trustProxy: trustProxyOf(raw('TRUST_PROXY')),
    },
  };

  if (problems.length > 0) throw new ConfigError([...new Set(problems)]);
  return cfg;
}

/** TRUST_PROXY: "true" (behind Caddy or nginx), "loopback" (the default) or a comma list of addresses. */
export function trustProxyOf(value: string): boolean | string {
  const v = value.trim().toLowerCase();
  if (v === 'true' || v === '1' || v === 'yes') return true;
  if (v === 'false' || v === '0' || v === 'no') return false;
  return v ? value.trim() : 'loopback';
}

/** A test mail server on this computer cannot offer TLS with a real certificate. */
function isLoopbackSmtp(url: string): boolean {
  try {
    const host = new URL(url).hostname.replace(/^\[(.*)\]$/, '$1');
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch {
    return false;
  }
}

/** The inbox from IMAP_* (null when IMAP_HOST is empty). The user name defaults to SMTP_USER. */
function imapSettings(env: NodeJS.ProcessEnv, problems: string[]): ImapSettings | null {
  const get = (name: string): string => (env[name] ?? '').trim();
  const host = get('IMAP_HOST');
  if (!host) return null;
  const security = get('IMAP_SECURITY') || 'tls';
  const port = Number(get('IMAP_PORT') || (security === 'tls' ? 993 : 143));
  if (!Number.isInteger(port) || port < 1 || port > 65535) problems.push('IMAP_PORT must be a port number');
  return {
    host,
    port: Number.isInteger(port) ? port : 993,
    secure: security !== 'starttls',
    user: get('IMAP_USER') || get('SMTP_USER'),
    pass: env.IMAP_PASSWORD ?? env.SMTP_PASSWORD ?? '',
    folder: get('IMAP_FOLDER') || 'INBOX',
  };
}

/**
 * Why `value` cannot be the address in real emails' links (null when it can): readers must be able
 * to open it, so it is https on a public host, never localhost, a single-label name or a private IP.
 */
export function publicBaseUrlProblem(value: string): string | null {
  const url = parseHttpUrl(value);
  if (!url) return 'it is not an http(s) address';
  if (url.protocol !== 'https:') return 'it must start with https://';
  const host = url.hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1').replace(/\.$/, '');
  if (isIP(host) !== 0) return isPrivateAddress(host) ? `${host} is a private address that readers cannot reach` : null;
  if (host === 'localhost' || /\.(localhost|local|internal|lan|home)$/.test(host) || !host.includes('.')) {
    return `${host} is a local name that readers cannot reach`;
  }
  return null;
}

/**
 * Loads `.env` (or the file named by ENV_FILE) into process.env, if it exists.
 * Existing environment variables win over the file.
 */
export function loadEnvFile(): string | null {
  const path = resolve(process.env.ENV_FILE ?? '.env');
  if (!existsSync(path)) return null;
  process.loadEnvFile(path);
  return path;
}

/** Non-secret settings, for `outreach check` and the admin page. */
export function describeConfig(cfg: Config): Record<string, string> {
  return {
    'Platform': cfg.platform.name,
    'Website': cfg.site.url,
    'Allowed hosts': cfg.site.allowedHosts.join(', '),
    'Segments': cfg.segments.map((s) => `${s.id} (${s.label})`).join('; '),
    'From': cfg.mail.from,
    'Reply-to': cfg.mail.replyTo ?? '(none)',
    'Transport': cfg.mail.transport === 'smtp' ? 'SMTP' : `files in ${cfg.mail.outboxDir}`,
    'Approvers': cfg.people.approvers.join(', '),
    'Public address': cfg.web.publicBaseUrl,
    'Admin page': cfg.web.adminPassword ? 'on (password set)' : 'off (ADMIN_PASSWORD not set)',
    'Time zone': cfg.schedule.timezone,
    'Draft / report / send slots': `${cfg.schedule.draftCron} / ${cfg.schedule.reportCron} / ${cfg.schedule.sendSlotsCron}`,
    'Writer': cfg.llm.provider === 'offline' ? 'offline template (no AI)' : `${cfg.llm.model}, effort ${cfg.llm.effort}; QA ${cfg.llm.qaModel}`,
    'Database': cfg.databasePath,
  };
}
