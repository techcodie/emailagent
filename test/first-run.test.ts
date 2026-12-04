import { mkdtempSync, readFileSync, statSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { hashPassword } from '../src/auth/passwords.js';
import { insertUser } from '../src/auth/users.js';
import { createRuntime } from '../src/runtime.js';
import { checkSetupCode, ensureSetupCode, isLoopbackAddress } from '../src/settings/first-run.js';
import { browser, testApp } from './helpers/app.js';

function scratch(): string {
  return mkdtempSync(join(tmpdir(), 'emailagent-first-run-'));
}

describe('first run with no environment', () => {
  it('loads a config from defaults and keeps a token secret file (0600) across restarts', () => {
    const dir = scratch();
    const env = { DATABASE_PATH: join(dir, 'data', 'outreach.db') };
    const first = createRuntime({ env });
    expect(first.cfg.platform.name).toBe('Your company');
    expect(first.cfg.mail.transport).toBe('file');
    expect(first.cfg.llm.provider).toBe('offline');
    expect(first.setupComplete).toBe(false);
    const file = join(dir, 'data', 'token-secret');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(dir, 'data')).mode & 0o777).toBe(0o700);
    const secret = first.cfg.tokenSecret;
    first.store.close();
    const second = createRuntime({ env });
    expect(second.cfg.tokenSecret).toBe(secret);
    expect(readFileSync(file, 'utf8')).toContain(secret);
    second.store.close();
  });

  it('makes a setup code only while there is no owner, and deletes it afterwards', async () => {
    const dir = scratch();
    const rt = createRuntime({ env: { DATABASE_PATH: join(dir, 'outreach.db') } });
    const code = ensureSetupCode(rt.store, rt.dataDir, false);
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    expect(statSync(join(dir, 'setup-code.txt')).mode & 0o777).toBe(0o600);
    expect(ensureSetupCode(rt.store, rt.dataDir, false)).toBe(code);
    expect(checkSetupCode(rt.store, rt.dataDir, false, (code ?? '').toLowerCase().replace('-', ' '))).toBe(true);
    expect(checkSetupCode(rt.store, rt.dataDir, false, 'AAAA-AAAA')).toBe(false);
    insertUser(rt.store, { name: 'Anil', email: 'anil@example.com', role: 'owner', receivesApprovals: true, passwordHash: await hashPassword('a-long-password') });
    expect(ensureSetupCode(rt.store, rt.dataDir, false)).toBeNull();
    expect(existsSync(join(dir, 'setup-code.txt'))).toBe(false);
    rt.store.close();
  });

  it('treats only this computer as loopback', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('203.0.113.9')).toBe(false);
  });

  it('tells the app an owner is needed, and whether the setup code is', async () => {
    const { app } = testApp();
    const b = await browser(app);
    const local = await b.get('/api/session');
    expect(local.json()).toMatchObject({ user: null, setup: { needsOwner: true, needsSetupCode: false, nextStep: 'owner' }, version: '2.0.0' });
    const remote = await app.inject({ method: 'GET', url: '/api/session', remoteAddress: '203.0.113.9' });
    expect((remote.json() as { setup: { needsSetupCode: boolean } }).setup.needsSetupCode).toBe(true);
  });
});
