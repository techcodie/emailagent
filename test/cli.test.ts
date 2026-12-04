import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fingerprintOf } from '../src/approval.js';
import { runCli, tickLines } from '../src/cli.js';
import { Store } from '../src/db/store.js';
import type { Campaign } from '../src/types.js';
import { testEnv } from './helpers/config.js';

// runCli loads .env into process.env and moves into its folder, so every test puts both back.
const REPO = process.cwd();
let savedEnv: NodeJS.ProcessEnv;
let stdout: string[];
let stderr: string[];

beforeEach(() => {
  savedEnv = { ...process.env };
  stdout = [];
  stderr = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stdout.push(String(chunk));
    return true;
  });
  vi.spyOn(process.stderr, 'write').mockImplementation((chunk: string | Uint8Array) => {
    stderr.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  process.chdir(REPO);
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
});

const printed = (): string => stdout.join('');
const complaints = (): string => stderr.join('');

/** A folder with a .env (file transport, offline writer) and a database; ENV_FILE points at it. */
function workspace(): { dir: string; dbPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'emailagent-cli-'));
  const dbPath = join(dir, 'outreach.db');
  const env = testEnv({ DATABASE_PATH: dbPath, OUTBOX_DIR: join(dir, 'outbox'), FEATURES_FILE: resolve(REPO, 'test/fixtures/features.yaml') });
  const lines = Object.entries(env).map(([key, value]) => `${key}=${JSON.stringify(value ?? '')}`);
  writeFileSync(join(dir, '.env'), `${lines.join('\n')}\n`);
  process.env.ENV_FILE = join(dir, '.env');
  return { dir, dbPath };
}

/** A QA-passed draft for the fashion group and `people` contacts who can receive it. */
function draftWithReaders(dbPath: string, people: number): Campaign {
  const store = Store.open(dbPath);
  try {
    for (let i = 1; i <= people; i += 1) {
      const { id } = store.upsertContact({ email: `reader${i}@example.org`, segment: 'fashion' });
      store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form-1' });
    }
    return store.createCampaign({
      runId: null,
      featureId: 'fabric-library',
      segment: 'fashion',
      status: 'draft',
      subject: 'Find any fabric in seconds',
      preheader: 'Search by colour, weave and weight',
      paragraphs: ['The library lists fabrics from mills.', 'You can search by colour and weave.', 'Shortlists can be shared.'],
      linkText: 'Open the fabric library',
      linkUrl: 'https://www.example.com/fabrics',
      image: null,
      facts: [],
      claimMap: [],
      qa: { verdict: 'pass', checks: [], ai: null, checkedAt: new Date().toISOString() },
      writer: 'offline-template',
    });
  } finally {
    store.close();
  }
}

function statusOf(dbPath: string, id: number): { status: string; queued: number } {
  const store = Store.open(dbPath);
  try {
    return { status: store.requireCampaign(id).status, queued: store.countQueued(id) };
  } finally {
    store.close();
  }
}

describe('outreach approve', () => {
  it('refuses an approver who is not in APPROVER_EMAILS', async () => {
    const { dbPath } = workspace();
    const campaign = draftWithReaders(dbPath, 3);
    expect(await runCli(['approve', String(campaign.id), '--by', 'someone@example.com'])).toBe(2);
    expect(complaints()).toContain('--by must be one of the addresses in APPROVER_EMAILS.');
    expect(statusOf(dbPath, campaign.id)).toEqual({ status: 'draft', queued: 0 });
  });

  it('shows the whole email and its fingerprint first, and approves nothing without --hash', async () => {
    const { dbPath } = workspace();
    const campaign = draftWithReaders(dbPath, 3);
    expect(await runCli(['approve', String(campaign.id), '--by', 'approver@example.com'])).toBe(1);
    const text = printed();
    expect(text).toContain('Would go to: 3 people right now');
    expect(text).toContain('Subject: Find any fabric in seconds');
    expect(text).toContain('You can search by colour and weave.');
    expect(text).toContain(`Fingerprint: ${fingerprintOf(campaign)}`);
    expect(text).toContain(`outreach approve ${campaign.id} --by approver@example.com --hash ${fingerprintOf(campaign)}`);
    expect(statusOf(dbPath, campaign.id)).toEqual({ status: 'draft', queued: 0 });
  });

  it('approves only with the fingerprint of the current text', async () => {
    const { dbPath } = workspace();
    const campaign = draftWithReaders(dbPath, 3);
    expect(await runCli(['approve', String(campaign.id), '--by', 'approver@example.com', '--hash', 'nonsense'])).toBe(2);
    expect(await runCli(['approve', String(campaign.id), '--by', 'approver@example.com', '--hash', '0123456789abcdef'])).toBe(1);
    expect(complaints()).toContain(`Campaign #${campaign.id} no longer has the fingerprint 0123456789abcdef`);
    expect(statusOf(dbPath, campaign.id)).toEqual({ status: 'draft', queued: 0 });

    expect(await runCli(['approve', String(campaign.id), '--by', 'approver@example.com', '--hash', fingerprintOf(campaign)])).toBe(0);
    expect(printed()).toContain('Approved. 3 recipient(s) are locked.');
    expect(statusOf(dbPath, campaign.id)).toEqual({ status: 'approved', queued: 3 });
  });
});

describe('outreach worker --once', () => {
  it('reports an approved campaign that waits for its send slot', async () => {
    const { dbPath } = workspace();
    const campaign = draftWithReaders(dbPath, 2);
    expect(await runCli(['approve', String(campaign.id), '--by', 'approver@example.com', '--hash', fingerprintOf(campaign)])).toBe(0);
    stdout.length = 0;
    expect(await runCli(['worker', '--once'])).toBe(0);
    expect(printed()).toMatch(/Nothing to send now\.|Campaign #\d+: sent \d+/);
  });

  it('lists what a tick sent before saying that sending stopped', () => {
    const stamp = '2026-12-08T05:31:00.000Z';
    const sentThenStopped = tickLines(
      { stopped: true, campaigns: [{ id: 1, sent: 4, failed: 0, skipped: 0, status: 'paused', note: 'Complaints reached 25.00% of emails sent (1 of 4); the limit is 0.10%' }] },
      stamp,
    );
    expect(sentThenStopped).toEqual([
      `${stamp}  Campaign #1: sent 4, failed 0, skipped 0; now paused (Complaints reached 25.00% of emails sent (1 of 4); the limit is 0.10%)`,
      `${stamp}  All sending is now stopped. See "outreach status".`,
    ]);
    expect(tickLines({ stopped: true, campaigns: [] }, stamp)).toEqual([`${stamp}  All sending is stopped; nothing was sent. See "outreach status".`]);
    expect(tickLines({ stopped: false, campaigns: [] }, stamp)).toEqual([`${stamp}  Nothing to send now.`]);
  });
});

describe('outreach init', () => {
  it('creates .env, the database and a features file to edit, in an empty folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'emailagent-init-'));
    delete process.env.ENV_FILE;
    process.chdir(dir);
    expect(await runCli(['init'])).toBe(0);
    const text = printed();
    expect(text).toContain('Created .env from .env.example, with a new random TOKEN_SECRET.');
    expect(text).toContain('Database ready: data/outreach.db');
    expect(text).toContain('Created config/features.yaml from the example features file.');
    expect(text).toContain('2. Edit config/features.yaml: list your own features');
    expect(readFileSync(join(dir, 'config/features.yaml'), 'utf8')).toBe(readFileSync(resolve(REPO, 'config/features.example.yaml'), 'utf8'));
    expect(existsSync(join(dir, 'data/outreach.db'))).toBe(true);
    expect(readFileSync(join(dir, '.env'), 'utf8')).toMatch(/^TOKEN_SECRET=\S{32,}$/m);

    // A second run keeps both files.
    writeFileSync(join(dir, 'config/features.yaml'), 'features: []\n');
    stdout.length = 0;
    expect(await runCli(['init'])).toBe(0);
    expect(printed()).toContain('.env already exists; left as it is.');
    expect(printed()).not.toContain('Created config/features.yaml');
    expect(readFileSync(join(dir, 'config/features.yaml'), 'utf8')).toBe('features: []\n');
  });
});

describe('outreach contacts import', () => {
  it('prints the import report, and a dry run saves nothing', async () => {
    const { dbPath } = workspace();
    const csv = resolve(REPO, 'examples/contacts.example.csv');
    expect(await runCli(['contacts', 'import', csv, '--dry-run'])).toBe(0);
    const text = printed();
    expect(text).toContain('Dry run: nothing was saved.');
    expect(text).toContain('  Rows read:                                9');
    expect(text).toContain('  Track A (consent on record, can be sent): 4');
    expect(text).toContain('  Track B (kept, never emailed):            4');
    expect(text).toContain('  On the "do not email" list, not imported: 0');
    expect(text).toContain('    line 9: email is not a valid address');
    expect(text).not.toContain('@example.com');
    const store = Store.open(dbPath);
    try {
      expect(store.audienceSummary()).toEqual([]);
    } finally {
      store.close();
    }
  });
});
