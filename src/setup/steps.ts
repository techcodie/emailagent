/**
 * Saving what the wizard and the Settings page ask for. Both use the same functions, so a value
 * means the same wherever it is typed. Every save is checked as a whole (the config must still
 * load), takes effect at once through `runtime.reload()`, and is audited with the section name
 * only, never the values.
 */
import Anthropic from '@anthropic-ai/sdk';
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { chmodSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';
import type {
  ClaudeSettingsInput,
  CompanySettingsInput,
  EmailAccountInput,
  LimitsInput,
  NotificationInput,
  ScheduleInput,
  TestResult,
} from '../api/contract.js';
import { ConfigError, isEmail, loadConfig } from '../config.js';
import type { Runtime } from '../runtime.js';
import { mergedEnv } from '../settings/effective.js';
import type { SettingKey } from '../settings/keys.js';
import { readSetting, SettingsError, writeSettings } from '../settings/store.js';
import { isPrivateAddress } from '../site/safe-fetch.js';
import { TransportError } from '../types.js';
import { log } from '../util/log.js';
import { ApiHttpError } from '../web/api/context.js';
import { mergedValues, segmentViews, simpleCron, WEEKDAYS } from '../settings/views.js';

type Values = Partial<Record<SettingKey, string | null>>;

/** Plain names for the config's variable names, so a problem reads well in the app. */
const FRIENDLY: Record<string, string> = {
  PLATFORM_NAME: 'Company name',
  PLATFORM_DESCRIPTION: 'Description',
  COMPANY_LEGAL_NAME: 'Legal name',
  POSTAL_ADDRESS: 'Postal address',
  PRIVACY_EMAIL: 'Privacy email',
  SITE_URL: 'Website',
  SEGMENTS: 'Groups',
  MAIL_FROM: 'Sender',
  MAIL_REPLY_TO: 'Reply-to address',
  SMTP_URL: 'Sending server',
  TIMEZONE: 'Time zone',
  REPORT_EMAILS: 'Report recipients',
};

/** Real emails carry unsubscribe links, so they need the app on a public https address. */
const NEEDS_PUBLIC_ADDRESS =
  'real emails need this app on a public https address, so every unsubscribe link works. For now keep "emails as files", or put the app on a server first (see the server guide)';

function friendly(problem: string): string {
  if (problem.startsWith('PUBLIC_BASE_URL') && problem.includes('MAIL_TRANSPORT=smtp')) return NEEDS_PUBLIC_ADDRESS;
  return problem.replace(/\b[A-Z][A-Z_]{2,}\b/g, (name) => FRIENDLY[name] ?? name);
}

/**
 * Saves values for one section. Fields the server's environment sets are left alone (they show
 * as "Set on the server"). Nothing is kept when the whole config would no longer load.
 */
export function saveSection(rt: Runtime, values: Values, actor: string, section: string): void {
  const locked = new Set(rt.lockedKeys());
  const allowed: Values = {};
  for (const [key, value] of Object.entries(values) as Array<[SettingKey, string | null]>) {
    if (!locked.has(key)) allowed[key] = value;
  }
  try {
    rt.store.tx(() => {
      writeSettings(rt.store, rt.cfg.tokenSecret, allowed, actor);
      // The whole config must still load with the new values; otherwise roll back.
      loadConfig(mergedEnv({ env: rt.env, store: rt.store, tokenSecret: rt.cfg.tokenSecret, dataDir: rt.dataDir }));
    });
  } catch (err) {
    if (err instanceof SettingsError) {
      const fields: Record<string, string> = {};
      for (const [key, problem] of Object.entries(err.fields)) fields[key] = `${FRIENDLY[key] ?? key} ${problem}`;
      throw new ApiHttpError(400, 'bad_request', 'Please check the highlighted fields.', fields);
    }
    if (err instanceof ConfigError) {
      throw new ApiHttpError(400, 'bad_request', `This cannot be saved yet: ${err.problems.map(friendly).join('; ')}.`);
    }
    throw err;
  }
  rt.reload();
  rt.store.audit(actor, 'settings.change', null, { section });
}

// ---------------------------------------------------------------------------
// Company
// ---------------------------------------------------------------------------

const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !/[\r\n]/.test(v), 'must be one line');

export const companySchema = z.object({
  companyName: oneLine(120).pipe(z.string().min(1, 'Please enter your company name')),
  description: oneLine(300).pipe(z.string().min(1, 'Please write one line about the company')),
  website: oneLine(300).pipe(z.string().min(1, 'Please enter your website')),
  legalName: oneLine(160).pipe(z.string().min(1, 'Please enter the legal name')),
  postalAddress: oneLine(300).pipe(z.string().min(1, 'Please enter the postal address')),
  privacyEmail: oneLine(254).refine((v) => isEmail(v), 'Please enter an email address'),
  brandColour: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Pick a colour like #5B4CDB'),
  segments: z
    .array(z.object({ id: z.string().regex(/^[a-z0-9_]{1,32}$/).optional(), label: oneLine(80).pipe(z.string().min(1, 'Give the group a name')) }))
    .min(1, 'Keep at least one group')
    .max(20),
});

/** "Film & OTT teams" → "film_ott_teams", unique among the ids already used. */
export function segmentIdFrom(label: string, taken: ReadonlySet<string>): string {
  const base =
    label
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 28) || 'group';
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}_${n}`;
  return id;
}

/** "www.example.com" → "https://www.example.com". */
export function normaliseWebsite(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '');
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

export function companyValues(rt: Runtime, input: CompanySettingsInput): Values {
  const taken = new Set<string>();
  const segments: string[] = [];
  for (const s of input.segments) {
    const id = s.id ?? segmentIdFrom(s.label, new Set([...taken, ...rt.cfg.segments.map((x) => x.id)]));
    if (taken.has(id)) continue;
    taken.add(id);
    segments.push(`${id}=${s.label.replace(/[;=]/g, ' ').trim()}`);
  }
  // A group that still has contacts cannot disappear: they would have no group.
  const removed = segmentViews(rt).filter((s) => !taken.has(s.id) && s.contacts > 0);
  if (removed.length > 0) {
    throw new ApiHttpError(409, 'conflict', `The group "${removed[0]?.label}" still has contacts, so it cannot be removed. Move them to another group first.`, {
      segments: 'A group with contacts cannot be removed.',
    });
  }
  const used = rt.store.db.prepare('SELECT DISTINCT segment FROM campaigns').all() as Array<{ segment: string }>;
  const orphan = used.find((u) => !taken.has(u.segment));
  if (orphan) {
    throw new ApiHttpError(409, 'conflict', 'A group that weekly emails were sent to cannot be removed.', { segments: 'A group with emails cannot be removed.' });
  }
  return {
    PLATFORM_NAME: input.companyName,
    PLATFORM_DESCRIPTION: input.description,
    SITE_URL: normaliseWebsite(input.website),
    COMPANY_LEGAL_NAME: input.legalName,
    POSTAL_ADDRESS: input.postalAddress,
    PRIVACY_EMAIL: input.privacyEmail,
    BRAND_COLOUR: input.brandColour.toUpperCase(),
    SEGMENTS: segments.join(';'),
  };
}

// ---------------------------------------------------------------------------
// Logo
// ---------------------------------------------------------------------------

const MAX_LOGO_BYTES = 512 * 1024;

/** PNG or JPEG only, recognised by their first bytes (SVG can carry scripts, so it is refused). */
export function logoType(bytes: Buffer): 'png' | 'jpg' | null {
  if (bytes.length >= 8 && bytes.readUInt32BE(0) === 0x89504e47) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  return null;
}

export function saveLogo(rt: Runtime, dataUrl: string, actor: string): void {
  const match = /^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!match) throw new ApiHttpError(400, 'bad_request', 'Please choose a PNG or JPEG picture.');
  const bytes = Buffer.from(match[2] ?? '', 'base64');
  if (bytes.length > MAX_LOGO_BYTES) throw new ApiHttpError(413, 'too_large', 'That picture is larger than 512 KB. Please choose a smaller one.');
  const type = logoType(bytes);
  if (!type) throw new ApiHttpError(400, 'bad_request', 'That file is not a PNG or JPEG picture.');
  const name = `logo-${randomBytes(6).toString('hex')}.${type}`;
  if (!rt.inMemory) {
    const file = join(rt.dataDir, name);
    writeFileSync(file, bytes, { mode: 0o600 });
    chmodSync(file, 0o600);
  }
  const previous = rt.cfg.app.logoFile;
  saveSection(rt, { LOGO_FILE: name }, actor, 'company logo');
  if (previous && previous !== name && !rt.inMemory) rmSync(join(rt.dataDir, previous), { force: true });
}

export function removeLogo(rt: Runtime, actor: string): void {
  const previous = rt.cfg.app.logoFile;
  saveSection(rt, { LOGO_FILE: null }, actor, 'company logo');
  if (previous && !rt.inMemory) rmSync(join(rt.dataDir, previous), { force: true });
}

// ---------------------------------------------------------------------------
// Email account
// ---------------------------------------------------------------------------

const hostSchema = z
  .string()
  .trim()
  .min(1, 'Please enter the server name')
  .max(253)
  .regex(/^[A-Za-z0-9.-]+$|^\[?[0-9a-fA-F:.]+\]?$/, 'Use a server name such as smtp.example.com');
const serverSchema = z.object({
  host: hostSchema,
  port: z.number().int().min(1).max(65535),
  security: z.enum(['tls', 'starttls']),
  username: z.string().trim().min(1, 'Please enter the user name').max(254),
  password: z.string().max(500).optional(),
});

export const emailSchema = z.object({
  mode: z.enum(['file', 'smtp']),
  preset: z.enum(['gmail', 'zoho', 'microsoft365', 'ses', 'hostinger', 'godaddy', 'other']).nullable(),
  fromName: oneLine(120),
  fromEmail: z.string().trim().max(254),
  replyTo: z.string().trim().max(254).nullable(),
  smtp: serverSchema.optional(),
  imap: serverSchema
    .extend({ folder: oneLine(200).optional(), sameAsSmtp: z.boolean(), username: z.string().trim().max(254), host: hostSchema })
    .nullable()
    .optional(),
  ses: z.object({ configurationSet: z.string().trim().max(200).nullable(), snsTopicArn: z.string().trim().max(300).nullable() }).optional(),
});

/**
 * Mail servers typed in settings must be on the internet: an address inside the server's own
 * network (or the cloud metadata service) is refused, unless ALLOW_PRIVATE_FETCH is set.
 */
export async function hostProblem(rt: Runtime, host: string): Promise<string | null> {
  if (rt.cfg.site.allowPrivateFetch) return null;
  const bare = host.replace(/^\[|\]$/g, '');
  if (/^localhost$/i.test(bare) || bare.toLowerCase().endsWith('.localhost')) return 'This server name points at this computer.';
  if (isIP(bare)) return isPrivateAddress(bare) ? 'This address is inside a private network.' : null;
  try {
    const answers = await Promise.race([
      lookup(bare, { all: true }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 2500).unref()),
    ]);
    if (answers.some((a) => isPrivateAddress(a.address))) return 'This server name points inside a private network.';
  } catch {
    // A name that does not resolve now is caught by the test buttons; it is not dangerous.
  }
  return null;
}

export async function emailValues(rt: Runtime, input: z.infer<typeof emailSchema>): Promise<Values> {
  const fields: Record<string, string> = {};
  if (!isEmail(input.fromEmail)) fields.fromEmail = 'Please enter the address emails come from.';
  if (input.replyTo && !isEmail(input.replyTo)) fields.replyTo = 'Please enter an email address, or leave it empty.';
  const name = input.fromName.replace(/[<>"]/g, '').trim();
  const values: Values = {
    MAIL_TRANSPORT: input.mode,
    MAIL_PRESET: input.preset,
    MAIL_FROM: name ? `${name} <${input.fromEmail}>` : input.fromEmail,
    MAIL_REPLY_TO: input.replyTo || null,
  };
  if (input.ses) {
    values.SES_CONFIGURATION_SET = input.ses.configurationSet || null;
    values.SES_SNS_TOPIC_ARN = input.ses.snsTopicArn || null;
  }
  const saved = mergedValues(rt);
  if (input.smtp) {
    const problem = await hostProblem(rt, input.smtp.host);
    if (problem) fields['smtp.host'] = problem;
    Object.assign(values, {
      SMTP_HOST: input.smtp.host,
      SMTP_PORT: String(input.smtp.port),
      SMTP_SECURITY: input.smtp.security,
      SMTP_USER: input.smtp.username,
    });
    if (input.smtp.password) values.SMTP_PASSWORD = input.smtp.password;
    else if (input.mode === 'smtp' && !saved.SMTP_PASSWORD) fields['smtp.password'] = 'Please enter the password.';
  } else if (input.mode === 'smtp' && !saved.SMTP_HOST && !saved.SMTP_URL) {
    fields['smtp.host'] = 'Please enter the sending server.';
  }
  if (input.imap === null) {
    Object.assign(values, { IMAP_HOST: null, IMAP_PORT: null, IMAP_SECURITY: null, IMAP_USER: null, IMAP_PASSWORD: null, IMAP_FOLDER: null });
  } else if (input.imap) {
    const problem = await hostProblem(rt, input.imap.host);
    if (problem) fields['imap.host'] = problem;
    const user = input.imap.sameAsSmtp ? (input.smtp?.username ?? saved.SMTP_USER ?? '') : input.imap.username;
    const pass = input.imap.sameAsSmtp ? (input.smtp?.password ?? saved.SMTP_PASSWORD ?? null) : (input.imap.password ?? null);
    if (!user) fields['imap.username'] = 'Please enter the user name.';
    Object.assign(values, {
      IMAP_HOST: input.imap.host,
      IMAP_PORT: String(input.imap.port),
      IMAP_SECURITY: input.imap.security,
      IMAP_USER: user,
      IMAP_FOLDER: input.imap.folder || null,
    });
    if (pass) values.IMAP_PASSWORD = pass;
    else if (!saved.IMAP_PASSWORD) fields['imap.password'] = 'Please enter the password.';
  }
  if (Object.keys(fields).length > 0) throw new ApiHttpError(400, 'bad_request', 'Please check the highlighted fields.', fields);
  return values;
}

/** Plain words for a failed test send; never the server's raw answer with addresses in it. */
function sendFailure(err: unknown): TestResult {
  const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : '';
  const text = err instanceof Error ? err.message : '';
  if (code === 'EAUTH' || /auth|535|534|username and password/i.test(text)) {
    return {
      ok: false,
      message: 'The email account did not accept the user name or password.',
      hint: 'For Gmail and Google Workspace, use an app password, not your normal one. For Microsoft 365, password sign-in may be blocked: ask your IT person.',
    };
  }
  if (/ECONNREFUSED|ETIMEDOUT|ENOTFOUND|ESOCKET|ECONNECTION|EDNS|timeout|getaddrinfo/i.test(`${code} ${text}`)) {
    return { ok: false, message: 'Could not reach the sending server.', hint: 'Check the server name and port. Port 465 uses TLS; port 587 uses STARTTLS.' };
  }
  if (err instanceof TransportError && err.setup) {
    return { ok: false, message: 'The email account refused the test email.', hint: 'Check that the "from" address belongs to this account.' };
  }
  return { ok: false, message: 'The test email could not be sent.', hint: 'Check the settings above and try again. Your provider\'s help page lists the right server and port.' };
}

export async function sendTestEmail(rt: Runtime, to: string): Promise<TestResult> {
  const company = rt.cfg.platform.name;
  try {
    await rt.transport.send({
      from: rt.cfg.mail.from,
      to,
      replyTo: rt.cfg.mail.replyTo,
      subject: `Test email from ${company}`,
      text: `Hello,\n\nThis is a test from the ${company} outreach app. If you can read this, the email account works.\n\nNothing else needs doing.`,
      html: `<p>Hello,</p><p>This is a test from the outreach app. If you can read this, the email account works.</p><p>Nothing else needs doing.</p>`,
      headers: {},
    });
  } catch (err) {
    log.warn('test email failed', { error: err instanceof Error ? err.name : 'unknown' });
    return sendFailure(err);
  }
  if (rt.cfg.mail.transport === 'file') {
    return { ok: true, message: 'Saved as a file on the server. No email account is connected yet, so nothing was really sent.', hint: null };
  }
  return { ok: true, message: 'Test email sent. Check your inbox in a minute (and the spam folder, just in case).', hint: null };
}

// ---------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------

export const claudeSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('claude'), apiKey: z.string().trim().min(20, 'That key looks too short').max(400).optional() }),
  z.object({ mode: z.literal('offline') }),
]);

export function claudeValues(rt: Runtime, input: ClaudeSettingsInput): Values {
  if (input.mode === 'offline') return { LLM_PROVIDER: 'offline' };
  const saved = mergedValues(rt).ANTHROPIC_API_KEY;
  if (!input.apiKey && !saved) throw new ApiHttpError(400, 'bad_request', 'Please paste your Claude key first.', { apiKey: 'Please paste your Claude key.' });
  return input.apiKey ? { LLM_PROVIDER: 'anthropic', ANTHROPIC_API_KEY: input.apiKey } : { LLM_PROVIDER: 'anthropic' };
}

/** Asks Anthropic about the model with the saved key: cheap, and it proves the key works. */
export async function checkClaude(rt: Runtime): Promise<TestResult> {
  const key = mergedValues(rt).ANTHROPIC_API_KEY ?? readSetting(rt.store, rt.cfg.tokenSecret, 'ANTHROPIC_API_KEY');
  if (!key) return { ok: false, message: 'No Claude key is saved yet.', hint: 'Paste your key from the Claude Console, then press Check the key.' };
  let result: TestResult;
  try {
    const client = new Anthropic({ apiKey: key, maxRetries: 1, timeout: 15_000 });
    await client.models.retrieve(rt.cfg.llm.model);
    result = { ok: true, message: 'The key works. Claude is ready.', hint: null };
  } catch (err) {
    result = claudeFailure(err);
  }
  rt.store.setMeta('claude_status', result.ok ? 'ok' : 'failing');
  if (result.ok) rt.store.deleteMeta('claude_last_error');
  else rt.store.setMeta('claude_last_error', result.message);
  return result;
}

function claudeFailure(err: unknown): TestResult {
  if (err instanceof Anthropic.AuthenticationError) {
    return { ok: false, message: 'Anthropic did not accept this key.', hint: 'Copy the whole key again from the Claude Console and paste it here.' };
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    return { ok: false, message: 'This key is not allowed to use Claude.', hint: 'Check the key\'s workspace and billing in the Claude Console.' };
  }
  if (err instanceof Anthropic.NotFoundError) {
    return { ok: false, message: 'The key works, but the chosen Claude model is not available to it.', hint: 'Check your plan in the Claude Console.' };
  }
  if (err instanceof Anthropic.RateLimitError) {
    return { ok: false, message: 'Anthropic is busy right now.', hint: 'Please try again in a minute.' };
  }
  return { ok: false, message: 'Could not reach Anthropic.', hint: 'Check the server\'s internet connection and try again.' };
}

// ---------------------------------------------------------------------------
// Schedule, limits, notifications
// ---------------------------------------------------------------------------

const weekday = z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 10:00');

export const scheduleSchema = z.object({
  timezone: z.string().trim().min(1).max(64),
  draftDay: weekday,
  draftTime: clock,
  sendDays: z.array(weekday).min(1, 'Pick at least one day'),
  sendTime: clock,
  reportDay: weekday,
  reportTime: clock,
  approvalHours: z.number().int().min(1).max(24 * 14),
});

export function scheduleValues(input: ScheduleInput): Values {
  return {
    TIMEZONE: input.timezone,
    DRAFT_CRON: simpleCron([input.draftDay], input.draftTime),
    SEND_SLOTS_CRON: simpleCron(input.sendDays, input.sendTime),
    REPORT_CRON: simpleCron([input.reportDay], input.reportTime),
    APPROVAL_TTL_HOURS: String(input.approvalHours),
  };
}

/** "Every Monday at 10:00 we write a draft. After your OK it goes out Tuesday to Thursday at 11:00." */
export function scheduleSentence(input: ScheduleInput): string {
  const names: Record<string, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' };
  const order = WEEKDAYS.map((d) => d);
  const days = [...input.sendDays].sort((a, b) => ((order.indexOf(a) + 6) % 7) - ((order.indexOf(b) + 6) % 7));
  const list = days.length > 2 && isRun(days) ? `${names[days[0] as string]} to ${names[days[days.length - 1] as string]}` : days.map((d) => names[d]).join(days.length === 2 ? ' or ' : ', ');
  return `Every ${names[input.draftDay]} at ${input.draftTime} we write a draft. After your OK it goes out ${list} at ${input.sendTime}.`;
}

function isRun(days: readonly string[]): boolean {
  const monFirst = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const idx = days.map((d) => monFirst.indexOf(d));
  return idx.every((v, i) => i === 0 || v === (idx[i - 1] as number) + 1);
}

export const limitsSchema = z.object({
  warmupDailyCaps: z.array(z.number().int().min(1).max(1_000_000)).min(1).max(30),
  dailySendCap: z.number().int().min(1).max(1_000_000),
  minDaysBetweenEmails: z.number().int().min(7, 'At least 7 days, so nobody gets more than one email a week').max(90),
  repeatGapWeeks: z.number().int().min(0).max(104),
  hardBouncePausePercent: z.number().gt(0).lt(100),
  complaintPausePercent: z.number().gt(0).lt(100),
  waveFirstPercent: z.number().int().min(1).max(100),
  waveGapMinutes: z.number().int().min(0).max(24 * 60),
  runBudgetInr: z.number().int().min(1).max(100_000),
});

export function limitsValues(input: LimitsInput): Values {
  const rate = (pct: number): string => String(Math.round((pct / 100) * 1e6) / 1e6);
  return {
    WARMUP_DAILY_CAPS: input.warmupDailyCaps.join(','),
    DAILY_SEND_CAP: String(input.dailySendCap),
    MIN_DAYS_BETWEEN_EMAILS: String(input.minDaysBetweenEmails),
    REPEAT_GAP_WEEKS: String(input.repeatGapWeeks),
    HARD_BOUNCE_PAUSE_RATE: rate(input.hardBouncePausePercent),
    COMPLAINT_PAUSE_RATE: rate(input.complaintPausePercent),
    WAVE_FIRST_PERCENT: String(input.waveFirstPercent),
    WAVE_GAP_MINUTES: String(input.waveGapMinutes),
    LLM_RUN_BUDGET_INR: String(input.runBudgetInr),
  };
}

export const notificationsSchema = z.object({
  dailySummaryEmail: z.boolean(),
  dailySummaryTime: clock,
  reportEmails: z.array(z.string().trim().refine((v) => isEmail(v), 'must be an email address')).max(20),
  pushKinds: z.array(z.enum(['approval_needed', 'interested_reply', 'sending_paused', 'weekly_report', 'inbox_failing'])),
});

export function notificationValues(input: NotificationInput): Values {
  return {
    NOTIFY_DAILY_SUMMARY: input.dailySummaryEmail ? 'true' : 'false',
    NOTIFY_DAILY_TIME: input.dailySummaryTime,
    REPORT_EMAILS: input.reportEmails.join(',') || null,
    NOTIFY_PUSH_KINDS: input.pushKinds.join(',') || 'none',
  };
}
