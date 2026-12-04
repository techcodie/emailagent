/**
 * The effective config: first-run defaults, then settings saved in the app, then the server's
 * environment (a non-empty variable always wins; the app shows such fields as "Set on the server").
 * `loadConfig` itself stays strict and unchanged, so version 1 behaves exactly as before.
 */
import { join } from 'node:path';
import { ConfigError, loadConfig, type Config } from '../config.js';
import type { Store } from '../db/store.js';
import { log } from '../util/log.js';
import { FIRST_RUN_DEFAULTS } from './first-run.js';
import { ALL_SETTING_KEYS } from './keys.js';
import { readSettings } from './store.js';

type Row = Record<string, unknown>;

export interface EffectiveInput {
  env: NodeJS.ProcessEnv;
  store: Store;
  tokenSecret: string;
  dataDir: string;
}

/** Setting keys the server's environment sets (non-empty): the app shows them read-only. */
export function envLockedKeys(env: NodeJS.ProcessEnv): string[] {
  const known = new Set<string>([...ALL_SETTING_KEYS, 'SMTP_URL', 'APPROVER_EMAILS']);
  return Object.keys(env).filter((k) => known.has(k) && (env[k] ?? '').trim() !== '');
}

/** Builds the merged environment `loadConfig` reads. */
export function mergedEnv(input: EffectiveInput, opts: { useSaved?: boolean } = {}): NodeJS.ProcessEnv {
  const { env, store, tokenSecret, dataDir } = input;
  const saved = opts.useSaved === false ? {} : readSettings(store, tokenSecret);
  const fromEnv: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && v.trim() !== '') fromEnv[k] = v;

  const merged: NodeJS.ProcessEnv = {
    ...FIRST_RUN_DEFAULTS,
    OUTBOX_DIR: join(dataDir, 'outbox'),
    ...saved,
    ...fromEnv,
    TOKEN_SECRET: tokenSecret,
    DATA_DIR: fromEnv.DATA_DIR ?? dataDir,
  };

  // Before an address is set, links point at this computer on the port the server listens on.
  if (!merged.PUBLIC_BASE_URL) merged.PUBLIC_BASE_URL = `http://localhost:${(merged.PORT ?? '').trim() || '8787'}`;
  if (!fromEnv.SMTP_URL) {
    const url = composeSmtpUrl(merged);
    if (url) merged.SMTP_URL = url;
  }
  if (!fromEnv.LLM_PROVIDER && !saved.LLM_PROVIDER) {
    merged.LLM_PROVIDER = merged.ANTHROPIC_API_KEY ? 'anthropic' : 'offline';
  }
  if (!fromEnv.APPROVER_EMAILS) merged.APPROVER_EMAILS = approverEmails(store).join(',');
  // Demo data must never reach a real inbox.
  if (store.getMeta('demo_mode') === '1') merged.MAIL_TRANSPORT = 'file';
  return merged;
}

/**
 * smtps:// for "tls", smtp:// for "starttls"; user and password URL-encoded, so characters like
 * "@", ":" or "/" in an app password are safe. Null when no SMTP host is saved.
 */
export function composeSmtpUrl(values: NodeJS.ProcessEnv): string | null {
  const host = (values.SMTP_HOST ?? '').trim();
  if (!host) return null;
  const security = (values.SMTP_SECURITY ?? 'starttls').trim();
  const scheme = security === 'tls' ? 'smtps' : 'smtp';
  const port = (values.SMTP_PORT ?? '').trim() || (security === 'tls' ? '465' : '587');
  const user = (values.SMTP_USER ?? '').trim();
  const pass = values.SMTP_PASSWORD ?? '';
  const auth = user ? `${encodeURIComponent(user)}${pass ? `:${encodeURIComponent(pass)}` : ''}@` : '';
  const hostPart = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${scheme}://${auth}${hostPart}:${port}`;
}

/**
 * Who gets the "waiting for your OK" email: active owners and approvers who asked for it; else the
 * owner; else a placeholder so the config loads before anyone has signed up.
 */
export function approverEmails(store: Store): string[] {
  const chosen = store.db
    .prepare("SELECT email FROM users WHERE active = 1 AND receives_approvals = 1 AND role IN ('owner','approver') ORDER BY id")
    .all() as Row[];
  if (chosen.length > 0) return chosen.map((r) => String(r.email));
  const owner = store.db.prepare("SELECT email FROM users WHERE active = 1 AND role = 'owner' ORDER BY id LIMIT 1").get() as Row | undefined;
  return [owner ? String(owner.email) : 'owner@example.com'];
}

/**
 * The config to run with. When saved settings make it invalid (they are checked before saving, so
 * this is rare), the defaults and environment alone are used and a warning names the problems.
 */
export function effectiveConfig(input: EffectiveInput): Config {
  try {
    return loadConfig(mergedEnv(input));
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    log.warn('saved settings are not valid; using the defaults and the environment', { problems: err.problems.length });
    return loadConfig(mergedEnv(input, { useSaved: false }));
  }
}
