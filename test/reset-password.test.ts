import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hashPassword, verifyPassword } from '../src/auth/passwords.js';
import { createSession } from '../src/auth/sessions.js';
import { insertUser } from '../src/auth/users.js';
import { runCli } from '../src/cli.js';
import { Store } from '../src/db/store.js';
import { testEnv } from './helpers/config.js';

const REPO = process.cwd();
const savedEnv = { ...process.env };
let stdout: string[] = [];
let stderr: string[] = [];

beforeEach(() => {
  stdout = [];
  stderr = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => (stdout.push(String(chunk)), true));
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => (stderr.push(String(chunk)), true));
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(REPO);
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

describe('outreach reset-password', () => {
  it('sets a new password, prints it once, ends sessions and audits', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'emailagent-reset-'));
    const dbPath = join(dir, 'outreach.db');
    const env = testEnv({ DATABASE_PATH: dbPath, OUTBOX_DIR: join(dir, 'outbox') });
    writeFileSync(join(dir, '.env'), Object.entries(env).map(([k, v]) => `${k}=${JSON.stringify(v ?? '')}`).join('\n'));
    process.env.ENV_FILE = join(dir, '.env');
    const store = Store.open(dbPath);
    const user = insertUser(store, { name: 'Anil', email: 'anil@example.com', role: 'owner', receivesApprovals: true, passwordHash: await hashPassword('the-old-password') });
    createSession(store, Number(user.id), null);
    store.close();

    expect(await runCli(['reset-password', '--email', 'Anil@example.com'])).toBe(0);
    const printed = stdout.join('');
    const password = /Password \(shown once\): (\S+)/.exec(printed)?.[1] ?? '';
    expect(password).toHaveLength(16);

    const after = Store.open(dbPath);
    const row = after.db.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id) as { password_hash: string };
    expect(await verifyPassword(password, row.password_hash)).toBe(true);
    expect((after.db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n).toBe(0);
    expect(after.auditLog().map((e) => e.action)).toContain('user.password_reset');
    after.close();

    expect(await runCli(['reset-password', '--email', 'nobody@example.com'])).toBe(1);
    expect(stderr.join('')).toContain('no team member');
  });
});
