/**
 * What the Settings page and the wizard show: each section built from the effective config and the
 * saved settings. Secrets appear only as `SecretStatus` ("Saved, ends in 4f2a"), never as values.
 */
import type {
  ClaudeSettings,
  CompanySettings,
  EmailAccountSettings,
  LimitsSettings,
  MailPresetId,
  MailSecurity,
  NotificationSettings,
  PushKind,
  Role,
  ScheduleSettings,
  SecretStatus,
  SegmentView,
  SendingState,
  SettingsView,
  Weekday,
} from '../api/contract.js';
import { listUsers } from '../auth/users.js';
import type { Runtime } from '../runtime.js';
import { brandOf } from '../web/api/auth.js';
import { mergedEnv } from './effective.js';
import type { SettingKey } from './keys.js';
import { secretStatus } from './secrets.js';

type Row = Record<string, unknown>;

export const PUSH_KINDS: readonly PushKind[] = ['approval_needed', 'interested_reply', 'sending_paused', 'weekly_report', 'inbox_failing'];

/** Field name in the app → the setting behind it, so env-set fields show as "Set on the server". */
const COMPANY_FIELDS: Record<string, SettingKey> = {
  companyName: 'PLATFORM_NAME',
  description: 'PLATFORM_DESCRIPTION',
  website: 'SITE_URL',
  legalName: 'COMPANY_LEGAL_NAME',
  postalAddress: 'POSTAL_ADDRESS',
  privacyEmail: 'PRIVACY_EMAIL',
  brandColour: 'BRAND_COLOUR',
  segments: 'SEGMENTS',
};
const EMAIL_FIELDS: Record<string, SettingKey | 'SMTP_URL'> = {
  mode: 'MAIL_TRANSPORT',
  fromName: 'MAIL_FROM',
  fromEmail: 'MAIL_FROM',
  replyTo: 'MAIL_REPLY_TO',
  smtpHost: 'SMTP_HOST',
  smtpPort: 'SMTP_PORT',
  smtpSecurity: 'SMTP_SECURITY',
  smtpUsername: 'SMTP_USER',
  smtpPassword: 'SMTP_PASSWORD',
  imapHost: 'IMAP_HOST',
  imapPort: 'IMAP_PORT',
  imapSecurity: 'IMAP_SECURITY',
  imapUsername: 'IMAP_USER',
  imapPassword: 'IMAP_PASSWORD',
  imapFolder: 'IMAP_FOLDER',
  sesConfigurationSet: 'SES_CONFIGURATION_SET',
  sesSnsTopicArn: 'SES_SNS_TOPIC_ARN',
};
const CLAUDE_FIELDS: Record<string, SettingKey> = { mode: 'LLM_PROVIDER', apiKey: 'ANTHROPIC_API_KEY', model: 'LLM_MODEL' };
const SCHEDULE_FIELDS: Record<string, SettingKey> = {
  timezone: 'TIMEZONE',
  draftDay: 'DRAFT_CRON',
  draftTime: 'DRAFT_CRON',
  sendDays: 'SEND_SLOTS_CRON',
  sendTime: 'SEND_SLOTS_CRON',
  reportDay: 'REPORT_CRON',
  reportTime: 'REPORT_CRON',
  approvalHours: 'APPROVAL_TTL_HOURS',
};
const LIMIT_FIELDS: Record<string, SettingKey> = {
  warmupDailyCaps: 'WARMUP_DAILY_CAPS',
  dailySendCap: 'DAILY_SEND_CAP',
  minDaysBetweenEmails: 'MIN_DAYS_BETWEEN_EMAILS',
  repeatGapWeeks: 'REPEAT_GAP_WEEKS',
  hardBouncePausePercent: 'HARD_BOUNCE_PAUSE_RATE',
  complaintPausePercent: 'COMPLAINT_PAUSE_RATE',
  waveFirstPercent: 'WAVE_FIRST_PERCENT',
  waveGapMinutes: 'WAVE_GAP_MINUTES',
  runBudgetInr: 'LLM_RUN_BUDGET_INR',
};

function lockedFields(rt: Runtime, fields: Record<string, string>): string[] {
  const locked = new Set(rt.lockedKeys());
  return Object.entries(fields)
    .filter(([, key]) => locked.has(key))
    .map(([field]) => field);
}

/** Every merged value (defaults, saved, environment). Server side only: it holds secrets. */
export function mergedValues(rt: Runtime): NodeJS.ProcessEnv {
  return mergedEnv({ env: rt.env, store: rt.store, tokenSecret: rt.cfg.tokenSecret, dataDir: rt.dataDir });
}

function envHas(rt: Runtime, key: string): boolean {
  return (rt.env[key] ?? '').trim() !== '';
}

// ---------------------------------------------------------------------------
// Company
// ---------------------------------------------------------------------------

export function segmentViews(rt: Runtime): SegmentView[] {
  const counts = new Map(rt.store.audienceSummary().map((r) => [r.segment, r]));
  return rt.cfg.segments.map((s) => ({ id: s.id, label: s.label, contacts: counts.get(s.id)?.total ?? 0, canEmail: counts.get(s.id)?.sendable ?? 0 }));
}

export function companyView(rt: Runtime): CompanySettings {
  const { cfg } = rt;
  return {
    companyName: cfg.platform.name,
    description: cfg.platform.description,
    website: cfg.site.url,
    legalName: cfg.platform.legalName,
    postalAddress: cfg.platform.postalAddress,
    privacyEmail: cfg.platform.privacyEmail,
    brandColour: cfg.app.brandColour,
    logoUrl: brandOf(rt).logoUrl,
    segments: segmentViews(rt),
    lockedFields: lockedFields(rt, COMPANY_FIELDS),
  };
}

// ---------------------------------------------------------------------------
// Email account
// ---------------------------------------------------------------------------

/** "Rangmanch <hello@example.com>" → name and address. */
export function splitMailbox(value: string): { name: string; email: string } {
  const match = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(value);
  if (match) return { name: (match[1] ?? '').trim(), email: (match[2] ?? '').trim() };
  return { name: '', email: value.trim() };
}

function security(value: string | undefined, fallback: MailSecurity): MailSecurity {
  return value === 'tls' || value === 'starttls' ? value : fallback;
}

export function emailView(rt: Runtime): EmailAccountSettings {
  const { cfg } = rt;
  const v = mergedValues(rt);
  const from = splitMailbox(cfg.mail.from);
  const smtpHost = (v.SMTP_HOST ?? '').trim();
  const imapHost = (v.IMAP_HOST ?? '').trim();
  const preset = (v.MAIL_PRESET ?? '').trim();
  return {
    mode: cfg.mail.transport,
    preset: preset ? (preset as MailPresetId) : null,
    fromName: from.name,
    fromEmail: from.email,
    replyTo: cfg.mail.replyTo,
    smtp: smtpHost
      ? {
          host: smtpHost,
          port: Number(v.SMTP_PORT ?? '') || (v.SMTP_SECURITY === 'tls' ? 465 : 587),
          security: security(v.SMTP_SECURITY, 'starttls'),
          username: v.SMTP_USER ?? '',
          password: secretStatus(v.SMTP_PASSWORD, envHas(rt, 'SMTP_PASSWORD'), false),
        }
      : null,
    imap: imapHost
      ? {
          host: imapHost,
          port: Number(v.IMAP_PORT ?? '') || 993,
          security: security(v.IMAP_SECURITY, 'tls'),
          username: v.IMAP_USER ?? '',
          password: secretStatus(v.IMAP_PASSWORD, envHas(rt, 'IMAP_PASSWORD'), false),
          folder: (v.IMAP_FOLDER ?? '').trim() || 'INBOX',
        }
      : null,
    ses: { configurationSet: cfg.mail.sesConfigurationSet, snsTopicArn: cfg.mail.sesSnsTopicArn },
    smtpFromServer: envHas(rt, 'SMTP_URL'),
    lockedFields: lockedFields(rt, EMAIL_FIELDS),
  };
}

// ---------------------------------------------------------------------------
// Claude
// ---------------------------------------------------------------------------

/** What Claude cost since the start of this month (UTC), in rupees. */
export function aiCostThisMonthInr(rt: Runtime): number {
  const now = rt.now();
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
  const row = rt.store.db.prepare('SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM llm_calls WHERE created_at >= ?').get(start) as Row;
  return Math.round(Number(row.usd) * rt.cfg.llm.usdInr * 100) / 100;
}

export function claudeView(rt: Runtime): ClaudeSettings {
  const v = mergedValues(rt);
  const offline = rt.cfg.llm.provider === 'offline';
  const saved = rt.store.getMeta('claude_status');
  const status = offline ? 'off' : saved === 'ok' || saved === 'failing' ? saved : 'not_checked';
  return {
    mode: offline ? 'offline' : 'claude',
    key: secretStatus(v.ANTHROPIC_API_KEY, envHas(rt, 'ANTHROPIC_API_KEY')),
    model: rt.cfg.llm.model,
    status,
    lastError: status === 'failing' ? rt.store.getMeta('claude_last_error') : null,
    costThisMonthInr: aiCostThisMonthInr(rt),
    budgetPerRunInr: rt.cfg.llm.runBudgetInr,
    lockedFields: lockedFields(rt, CLAUDE_FIELDS),
  };
}

// ---------------------------------------------------------------------------
// Schedule: friendly day and time over the cron lines
// ---------------------------------------------------------------------------

export const WEEKDAYS: readonly Weekday[] = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export interface SimpleCron {
  days: Weekday[];
  time: string;
}

function expandDays(field: string): Weekday[] | null {
  if (field === '*') return ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
  const out = new Set<Weekday>();
  for (const part of field.split(',')) {
    const range = /^([0-7])(?:-([0-7]))?$/.exec(part);
    if (!range) return null;
    const from = Number(range[1]);
    const to = range[2] === undefined ? from : Number(range[2]);
    if (to < from) return null;
    for (let d = from; d <= to; d += 1) out.add(WEEKDAYS[d % 7] as Weekday);
  }
  // Monday first, as people read a week in India.
  return ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].filter((d) => out.has(d as Weekday)) as Weekday[];
}

/** "0 10 * * 1" → Monday 10:00. Null when the line is more than a day-and-time rule. */
export function parseSimpleCron(line: string): SimpleCron | null {
  const parts = line.trim().split(/\s+/);
  if (parts.length !== 5) return null;
  const [min, hour, dom, month, dow] = parts as [string, string, string, string, string];
  if (!/^\d{1,2}$/.test(min) || !/^\d{1,2}$/.test(hour) || dom !== '*' || month !== '*') return null;
  const m = Number(min);
  const h = Number(hour);
  if (m > 59 || h > 23) return null;
  const days = expandDays(dow);
  if (!days || days.length === 0) return null;
  return { days, time: `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}` };
}

/** Monday 10:00 → "0 10 * * 1". */
export function simpleCron(days: readonly Weekday[], time: string): string {
  const [h, m] = time.split(':').map(Number);
  const numbers = [...new Set(days.map((d) => WEEKDAYS.indexOf(d)))].sort((a, b) => a - b);
  return `${m ?? 0} ${h ?? 0} * * ${numbers.join(',')}`;
}

export function scheduleView(rt: Runtime): ScheduleSettings {
  const { schedule, rules } = rt.cfg;
  const draft = parseSimpleCron(schedule.draftCron);
  const send = parseSimpleCron(schedule.sendSlotsCron);
  const report = parseSimpleCron(schedule.reportCron);
  return {
    timezone: schedule.timezone,
    draftDay: draft?.days[0] ?? 'mon',
    draftTime: draft?.time ?? '10:00',
    sendDays: send?.days ?? ['tue', 'wed', 'thu'],
    sendTime: send?.time ?? '11:00',
    reportDay: report?.days[0] ?? 'mon',
    reportTime: report?.time ?? '09:00',
    approvalHours: rules.approvalTtlHours,
    advanced: {
      draftCron: schedule.draftCron,
      sendSlotsCron: schedule.sendSlotsCron,
      reportCron: schedule.reportCron,
      custom: !draft || !send || !report || draft.days.length !== 1 || report.days.length !== 1,
    },
    lockedFields: lockedFields(rt, SCHEDULE_FIELDS),
  };
}

// ---------------------------------------------------------------------------
// Limits, notifications, sending
// ---------------------------------------------------------------------------

/** 0.02 → 2, keeping small rates such as 0.001 → 0.1 exact. */
function percent(rate: number): number {
  return Math.round(rate * 100 * 1000) / 1000;
}

export function limitsView(rt: Runtime): LimitsSettings {
  const { rules, llm } = rt.cfg;
  return {
    warmupDailyCaps: [...rules.warmupDailyCaps],
    dailySendCap: rules.dailySendCap,
    minDaysBetweenEmails: rules.minDaysBetweenEmails,
    repeatGapWeeks: rules.repeatGapWeeks,
    hardBouncePausePercent: percent(rules.hardBouncePauseRate),
    complaintPausePercent: percent(rules.complaintPauseRate),
    waveFirstPercent: rules.waveFirstPercent,
    waveGapMinutes: rules.waveGapMinutes,
    runBudgetInr: llm.runBudgetInr,
    lockedFields: lockedFields(rt, LIMIT_FIELDS),
  };
}

export function notificationsView(rt: Runtime): NotificationSettings {
  const v = mergedValues(rt);
  const kinds = (v.NOTIFY_PUSH_KINDS ?? '').trim();
  return {
    dailySummaryEmail: v.NOTIFY_DAILY_SUMMARY === 'true',
    dailySummaryTime: (v.NOTIFY_DAILY_TIME ?? '').trim() || '18:00',
    reportEmails: [...rt.cfg.people.reportTo],
    pushKinds: kinds ? PUSH_KINDS.filter((k) => kinds.split(',').includes(k)) : [...PUSH_KINDS],
  };
}

export function sendingView(rt: Runtime): SendingState {
  const state = rt.store.sendingStopped();
  if (!state.stopped) return { stopped: false, reason: null, at: null, by: null };
  const row = rt.store.db.prepare("SELECT actor FROM audit_log WHERE action = 'sending.stop_all' ORDER BY id DESC LIMIT 1").get() as Row | undefined;
  return { stopped: true, reason: state.reason, at: state.at, by: row ? String(row.actor) : null };
}

/**
 * What a team member who is not the owner sees: no mail servers, user names or key endings. They
 * cannot change these settings, and they are the most useful details to someone guessing a password.
 */
export function settingsViewFor(rt: Runtime, role: Role): SettingsView {
  const view = settingsView(rt);
  if (role === 'owner') return view;
  const hide = (s: SecretStatus): SecretStatus => ({ ...s, endsWith: null });
  const { email, claude } = view;
  return {
    ...view,
    email: {
      ...email,
      smtp: email.smtp ? { ...email.smtp, host: '', username: '', password: hide(email.smtp.password) } : null,
      imap: email.imap ? { ...email.imap, host: '', username: '', password: hide(email.imap.password) } : null,
    },
    claude: { ...claude, key: hide(claude.key), lastError: null },
  };
}

export function settingsView(rt: Runtime): SettingsView {
  return {
    company: companyView(rt),
    email: emailView(rt),
    claude: claudeView(rt),
    schedule: scheduleView(rt),
    limits: limitsView(rt),
    notifications: notificationsView(rt),
    team: listUsers(rt.store),
    sending: sendingView(rt),
    demo: rt.demo,
    publicBaseUrl: rt.cfg.web.publicBaseUrl,
  };
}
