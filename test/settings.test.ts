import { describe, expect, it } from 'vitest';
import { composeSmtpUrl, mergedEnv } from '../src/settings/effective.js';
import { decryptSecret, encryptSecret, secretStatus } from '../src/settings/secrets.js';
import { readSetting, readSettings, SettingsError, writeSettings } from '../src/settings/store.js';
import { createRuntime } from '../src/runtime.js';
import { memoryStore } from './helpers/config.js';

const SECRET = 'a-token-secret-for-tests-0123456789abcdef';

describe('secrets', () => {
  it('round-trips with AES-256-GCM and binds the setting name', () => {
    const stored = encryptSecret(SECRET, 'SMTP_PASSWORD', 'app-pass word/with:odd@chars');
    expect(stored).toMatch(/^v1\.[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(stored).not.toContain('app-pass');
    expect(decryptSecret(SECRET, 'SMTP_PASSWORD', stored)).toBe('app-pass word/with:odd@chars');
    expect(decryptSecret(SECRET, 'IMAP_PASSWORD', stored)).toBeNull();
    expect(decryptSecret('another-token-secret-0123456789abcdef', 'SMTP_PASSWORD', stored)).toBeNull();
  });

  it('shows only whether a secret is saved and its last 4 characters', () => {
    expect(secretStatus('sk-ant-made-up-key-4f2a', false)).toEqual({ saved: true, endsWith: '4f2a', fromServer: false });
    expect(secretStatus(null, true)).toEqual({ saved: false, endsWith: null, fromServer: true });
  });

  it('stores secrets encrypted in the database and checks values', () => {
    const store = memoryStore();
    writeSettings(store, SECRET, { ANTHROPIC_API_KEY: 'sk-ant-made-up-key', PLATFORM_NAME: 'Rangmanch' }, 'app (Anil)');
    const raw = store.db.prepare("SELECT value, secret FROM settings WHERE key = 'ANTHROPIC_API_KEY'").get() as { value: string; secret: number };
    expect(raw.secret).toBe(1);
    expect(raw.value).not.toContain('made-up');
    expect(readSetting(store, SECRET, 'ANTHROPIC_API_KEY')).toBe('sk-ant-made-up-key');
    expect(readSettings(store, SECRET)).toMatchObject({ PLATFORM_NAME: 'Rangmanch' });
    expect(() => writeSettings(store, SECRET, { BRAND_COLOUR: 'purple' }, null)).toThrow(SettingsError);
    writeSettings(store, SECRET, { PLATFORM_NAME: null }, null);
    expect(readSetting(store, SECRET, 'PLATFORM_NAME')).toBeNull();
  });
});

describe('effective config', () => {
  it('composes SMTP_URL with special characters encoded', () => {
    expect(composeSmtpUrl({ SMTP_HOST: 'smtp.gmail.com', SMTP_PORT: '465', SMTP_SECURITY: 'tls', SMTP_USER: 'me@example.com', SMTP_PASSWORD: 'p@ss:w/rd' })).toBe(
      'smtps://me%40example.com:p%40ss%3Aw%2Frd@smtp.gmail.com:465',
    );
    expect(composeSmtpUrl({ SMTP_HOST: 'smtp.zoho.in', SMTP_SECURITY: 'starttls', SMTP_USER: 'a@b.in', SMTP_PASSWORD: 'x' })).toBe('smtp://a%40b.in:x@smtp.zoho.in:587');
    expect(composeSmtpUrl({})).toBeNull();
  });

  it('lets a non-empty environment variable win over a saved setting', () => {
    const store = memoryStore();
    writeSettings(store, SECRET, { PLATFORM_NAME: 'Saved name', TIMEZONE: 'Asia/Dubai' }, null);
    const env = mergedEnv({ env: { PLATFORM_NAME: 'From the server', TIMEZONE: '' }, store, tokenSecret: SECRET, dataDir: '/tmp/x' });
    expect(env.PLATFORM_NAME).toBe('From the server');
    expect(env.TIMEZONE).toBe('Asia/Dubai');
    expect(env.LLM_PROVIDER).toBe('offline');
    expect(env.APPROVER_EMAILS).toBe('owner@example.com');
  });

  it('reloads the runtime config after a setting changes', () => {
    const store = memoryStore();
    const rt = createRuntime({ env: { DATABASE_PATH: ':memory:' }, store });
    expect(rt.cfg.platform.name).toBe('Your company');
    let told = 0;
    rt.onChange(() => (told += 1));
    writeSettings(store, rt.cfg.tokenSecret, { PLATFORM_NAME: 'Rangmanch Costumes', ANTHROPIC_API_KEY: 'sk-ant-made-up-key' }, null);
    rt.reload();
    expect(rt.cfg.platform.name).toBe('Rangmanch Costumes');
    expect(rt.cfg.llm.provider).toBe('anthropic');
    expect(rt.cfg.llm.apiKey).toBe('sk-ant-made-up-key');
    expect(told).toBe(1);
  });
});
