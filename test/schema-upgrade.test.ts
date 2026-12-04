import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { Store } from '../src/db/store.js';
import { SCHEMA_SQL as V1_SQL } from './fixtures/schema-v1.js';

const NEW_TABLES = [
  'settings', 'users', 'sessions', 'features', 'updates', 'update_reads', 'mail_threads', 'mail_messages',
  'oauth_clients', 'oauth_requests', 'oauth_grants', 'oauth_codes', 'oauth_tokens', 'push_subscriptions', 'demo_rows',
];

describe('schema upgrade', () => {
  it('opens a version 1 database file, adds every new table and keeps the old rows', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'emailagent-upgrade-')), 'outreach.db');
    const v1 = new Database(path);
    v1.exec(V1_SQL);
    v1.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '2')").run();
    const now = new Date().toISOString();
    v1.prepare('INSERT INTO contacts (email, email_hash, segment, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run('meera@example.org', 'hash-1', 'fashion', now, now);
    v1.close();

    const store = Store.open(path);
    const tables = (store.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((r) => r.name);
    for (const t of NEW_TABLES) expect(tables).toContain(t);
    expect(store.getMeta('schema_version')).toBe('3');
    expect(store.getContactByEmail('meera@example.org')?.segment).toBe('fashion');
    store.audit('cli', 'contact.erase', null, {});
    expect((store.db.prepare('SELECT COUNT(*) AS n FROM updates').get() as { n: number }).n).toBe(1);
    store.close();
  });
});
