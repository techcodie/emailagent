/**
 * Settings saved in the database. Secrets are encrypted on the way in and decrypted only on the
 * server; callers that answer the browser use `secretStatus`, never the value.
 */
import type { Store } from '../db/store.js';
import { isSecretKey, isSettingKey, settingProblem, type SettingKey } from './keys.js';
import { decryptSecret, encryptSecret } from './secrets.js';

type Row = Record<string, unknown>;

export class SettingsError extends Error {
  constructor(readonly fields: Record<string, string>) {
    super('Some settings are not valid');
    this.name = 'SettingsError';
  }
}

/** Every saved setting as plain text (secrets decrypted). Unreadable secrets are left out. */
export function readSettings(store: Store, tokenSecret: string): Partial<Record<SettingKey, string>> {
  const rows = store.db.prepare('SELECT key, value, secret FROM settings').all() as Row[];
  const out: Partial<Record<SettingKey, string>> = {};
  for (const r of rows) {
    const key = String(r.key);
    if (!isSettingKey(key)) continue;
    const value = Number(r.secret) === 1 ? decryptSecret(tokenSecret, key, String(r.value)) : String(r.value);
    if (value !== null) out[key] = value;
  }
  return out;
}

export function readSetting(store: Store, tokenSecret: string, key: SettingKey): string | null {
  const row = store.db.prepare('SELECT value, secret FROM settings WHERE key = ?').get(key) as Row | undefined;
  if (!row) return null;
  return Number(row.secret) === 1 ? decryptSecret(tokenSecret, key, String(row.value)) : String(row.value);
}

/**
 * Saves values in one transaction: a string sets, null or '' removes. Every value is checked
 * first; nothing is saved when any is wrong (SettingsError names the fields).
 */
export function writeSettings(
  store: Store,
  tokenSecret: string,
  values: Partial<Record<SettingKey, string | null>>,
  by: string | null,
): void {
  const problems: Record<string, string> = {};
  for (const [key, value] of Object.entries(values)) {
    if (!isSettingKey(key)) {
      problems[key] = 'is not a setting';
      continue;
    }
    if (value === null || value === undefined || value === '') continue;
    const problem = settingProblem(key, value);
    if (problem) problems[key] = problem;
  }
  if (Object.keys(problems).length > 0) throw new SettingsError(problems);

  const now = new Date().toISOString();
  store.tx(() => {
    for (const [key, value] of Object.entries(values) as Array<[SettingKey, string | null | undefined]>) {
      if (value === null || value === undefined || value === '') {
        store.db.prepare('DELETE FROM settings WHERE key = ?').run(key);
        continue;
      }
      const secret = isSecretKey(key);
      const stored = secret ? encryptSecret(tokenSecret, key, value) : value;
      store.db
        .prepare(
          `INSERT INTO settings (key, value, secret, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, secret = excluded.secret,
             updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
        )
        .run(key, stored, secret ? 1 : 0, now, by);
    }
  });
}
