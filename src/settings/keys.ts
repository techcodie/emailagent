/**
 * Every setting the app can save. The keys are the version 1 environment variable names, so the
 * database and the environment merge into one map, and a server's environment always wins.
 */
import { z } from 'zod';

const line = (max = 300) => z.string().max(max).refine((v) => !/[\r\n]/.test(v), 'must be one line');
const whole = (min: number, max: number) =>
  z.string().regex(/^\d+$/, 'must be a whole number').refine((v) => Number(v) >= min && Number(v) <= max, `must be from ${min} to ${max}`);
const fraction = z.string().refine((v) => Number(v) > 0 && Number(v) < 1, 'must be a fraction between 0 and 1');
const oneOf = (...values: string[]) => z.string().refine((v) => values.includes(v), `must be one of ${values.join(', ')}`);
const yesNo = oneOf('true', 'false');
const colour = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must look like #5B4CDB');
const port = whole(1, 65535);
const secret = z.string().min(1).max(4000);

export interface SettingKeyDef {
  /** Saved encrypted and never sent back to the browser. */
  secret: boolean;
  schema: z.ZodType<string>;
}

export const SETTING_KEYS = {
  // Version 1 settings (the same names as the environment variables).
  PLATFORM_NAME: { secret: false, schema: line(120) },
  PLATFORM_DESCRIPTION: { secret: false, schema: line(300) },
  COMPANY_LEGAL_NAME: { secret: false, schema: line(160) },
  POSTAL_ADDRESS: { secret: false, schema: line(300) },
  PRIVACY_EMAIL: { secret: false, schema: line(254) },
  SITE_URL: { secret: false, schema: line(300) },
  SITE_ALLOWED_HOSTS: { secret: false, schema: line(1000) },
  SEGMENTS: { secret: false, schema: line(2000) },
  MAIL_FROM: { secret: false, schema: line(300) },
  MAIL_REPLY_TO: { secret: false, schema: line(254) },
  MAIL_TRANSPORT: { secret: false, schema: oneOf('smtp', 'file') },
  SES_CONFIGURATION_SET: { secret: false, schema: line(200) },
  SES_SNS_TOPIC_ARN: { secret: false, schema: line(300) },
  TEST_EMAILS: { secret: false, schema: line(2000) },
  REPORT_EMAILS: { secret: false, schema: line(2000) },
  PUBLIC_BASE_URL: { secret: false, schema: line(300) },
  TIMEZONE: { secret: false, schema: line(64) },
  DRAFT_CRON: { secret: false, schema: line(100) },
  REPORT_CRON: { secret: false, schema: line(100) },
  SEND_SLOTS_CRON: { secret: false, schema: line(100) },
  APPROVAL_TTL_HOURS: { secret: false, schema: whole(1, 24 * 14) },
  REPEAT_GAP_WEEKS: { secret: false, schema: whole(0, 104) },
  MIN_DAYS_BETWEEN_EMAILS: { secret: false, schema: whole(7, 90) },
  WAVE_FIRST_PERCENT: { secret: false, schema: whole(1, 100) },
  WAVE_GAP_MINUTES: { secret: false, schema: whole(0, 24 * 60) },
  WARMUP_DAILY_CAPS: { secret: false, schema: z.string().regex(/^\d+(,\d+)*$/, 'must be numbers separated by commas') },
  DAILY_SEND_CAP: { secret: false, schema: whole(1, 1_000_000) },
  HARD_BOUNCE_PAUSE_RATE: { secret: false, schema: fraction },
  COMPLAINT_PAUSE_RATE: { secret: false, schema: fraction },
  LLM_PROVIDER: { secret: false, schema: oneOf('anthropic', 'offline') },
  LLM_MODEL: { secret: false, schema: line(100) },
  LLM_EFFORT: { secret: false, schema: oneOf('low', 'medium', 'high', 'xhigh', 'max') },
  LLM_RUN_BUDGET_INR: { secret: false, schema: whole(1, 100_000) },
  // Secrets: encrypted in the database.
  ANTHROPIC_API_KEY: { secret: true, schema: secret },
  SMTP_PASSWORD: { secret: true, schema: secret },
  IMAP_PASSWORD: { secret: true, schema: secret },
  VAPID_PRIVATE_KEY: { secret: true, schema: secret },
  // Version 2 only.
  MAIL_PRESET: { secret: false, schema: oneOf('gmail', 'zoho', 'microsoft365', 'ses', 'hostinger', 'godaddy', 'other') },
  SMTP_HOST: { secret: false, schema: line(253) },
  SMTP_PORT: { secret: false, schema: port },
  SMTP_SECURITY: { secret: false, schema: oneOf('tls', 'starttls') },
  SMTP_USER: { secret: false, schema: line(254) },
  IMAP_HOST: { secret: false, schema: line(253) },
  IMAP_PORT: { secret: false, schema: port },
  IMAP_SECURITY: { secret: false, schema: oneOf('tls', 'starttls') },
  IMAP_USER: { secret: false, schema: line(254) },
  IMAP_FOLDER: { secret: false, schema: line(200) },
  BRAND_COLOUR: { secret: false, schema: colour },
  LOGO_FILE: { secret: false, schema: z.string().regex(/^logo-[a-z0-9-]+\.(png|jpg)$/, 'must be a logo file name') },
  NOTIFY_DAILY_SUMMARY: { secret: false, schema: yesNo },
  NOTIFY_DAILY_TIME: { secret: false, schema: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must look like 18:00') },
  NOTIFY_PUSH_KINDS: { secret: false, schema: line(300) },
  VAPID_PUBLIC_KEY: { secret: false, schema: line(200) },
} as const satisfies Record<string, SettingKeyDef>;

export type SettingKey = keyof typeof SETTING_KEYS;

export const ALL_SETTING_KEYS = Object.keys(SETTING_KEYS) as SettingKey[];

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(SETTING_KEYS, key);
}

export function isSecretKey(key: SettingKey): boolean {
  return SETTING_KEYS[key].secret;
}

/** Checks one value. Returns a plain problem, or null when it is fine. */
export function settingProblem(key: SettingKey, value: string): string | null {
  const result = SETTING_KEYS[key].schema.safeParse(value);
  return result.success ? null : (result.error.issues[0]?.message ?? 'is not valid');
}
