import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig, type Config } from '../../src/config.js';
import { Store } from '../../src/db/store.js';

export const TEST_SECRET = 'test-secret-0123456789abcdef0123456789abcdef';

/** A complete, valid environment for tests. Override any variable per test. */
export function testEnv(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  const dir = mkdtempSync(join(tmpdir(), 'emailagent-test-'));
  return {
    PLATFORM_NAME: 'Example Platform',
    PLATFORM_DESCRIPTION: 'a B2B platform for fashion designers and costume teams in film and OTT in India',
    COMPANY_LEGAL_NAME: 'Example Platform Private Limited',
    POSTAL_ADDRESS: '12 Example Road, Andheri West, Mumbai 400053, India',
    PRIVACY_EMAIL: 'privacy@example.com',
    SITE_URL: 'https://www.example.com',
    SITE_ALLOWED_HOSTS: 'cdn.example.com',
    SEGMENTS: 'fashion=Fashion designers and labels;film_ott=Costume teams in film and OTT',
    MAIL_FROM: 'Example Platform <hello@mail.example.com>',
    MAIL_REPLY_TO: 'team@example.com',
    MAIL_TRANSPORT: 'file',
    OUTBOX_DIR: join(dir, 'outbox'),
    APPROVER_EMAILS: 'approver@example.com',
    TEST_EMAILS: 'tester@example.com',
    PUBLIC_BASE_URL: 'https://agent.example.com',
    TOKEN_SECRET: TEST_SECRET,
    ADMIN_PASSWORD: 'correct-horse-battery',
    LLM_PROVIDER: 'offline',
    DATABASE_PATH: ':memory:',
    FEATURES_FILE: 'test/fixtures/features.yaml',
    ...overrides,
  };
}

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig(testEnv(overrides));
}

export function memoryStore(): Store {
  return Store.open(':memory:');
}
