import { chmodSync, mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, addressOf, loadConfig } from '../src/config.js';
import { Store } from '../src/db/store.js';
import { loadFeatures, pickNext } from '../src/features.js';
import { cancelCampaign } from '../src/pipeline/run.js';
import type { NewCampaign } from '../src/types.js';
import { contentHash, emailHash, signToken, verifyToken } from '../src/util/crypto.js';
import { localDay, nextCronRun } from '../src/util/time.js';
import { hostAllowed, urlAllowed, withUtm } from '../src/util/urls.js';
import { TEST_SECRET, memoryStore, testConfig, testEnv } from './helpers/config.js';

function newCampaign(overrides: Partial<NewCampaign> = {}): NewCampaign {
  return {
    runId: null,
    featureId: 'fabric-library',
    segment: 'fashion',
    status: 'draft',
    subject: 'Find any fabric in seconds',
    preheader: 'Search by colour, weave and weight',
    paragraphs: ['One.', 'Two.', 'Three.'],
    linkText: 'Open the fabric library',
    linkUrl: 'https://www.example.com/fabrics',
    image: null,
    facts: [],
    claimMap: [],
    qa: { verdict: 'pass', checks: [], ai: null, checkedAt: new Date().toISOString() },
    writer: 'offline-template',
    ...overrides,
  };
}

describe('config', () => {
  it('loads a complete environment with the plan defaults', () => {
    const cfg = testConfig();
    expect(cfg.site.allowedHosts).toEqual(['www.example.com', 'cdn.example.com']);
    expect(cfg.segments.map((s) => s.id)).toEqual(['fashion', 'film_ott']);
    expect(cfg.rules.approvalTtlHours).toBe(72);
    expect(cfg.rules.repeatGapWeeks).toBe(8);
    expect(cfg.rules.hardBouncePauseRate).toBe(0.02);
    expect(cfg.rules.complaintPauseRate).toBe(0.001);
    expect(cfg.llm.model).toBe('claude-opus-5-5');
    expect(cfg.people.testRecipients).toEqual(['approver@example.com', 'tester@example.com']);
    expect(cfg.people.reportTo).toEqual(['approver@example.com']);
  });

  it('names every missing or bad variable without echoing values', () => {
    const env = testEnv({ TOKEN_SECRET: 'short-secret-value', APPROVER_EMAILS: '', MAIL_TRANSPORT: 'smtp', SITE_URL: 'http://plain.example.com', SES_SNS_TOPIC_ARN: 'arn:aws:sns:s3:1:ses-events' });
    let error: unknown;
    try {
      loadConfig(env);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ConfigError);
    const message = (error as ConfigError).message;
    expect(message).toContain('TOKEN_SECRET must be at least 32 characters');
    expect(message).toContain('APPROVER_EMAILS needs at least one address');
    expect(message).toContain('SMTP_URL is required when MAIL_TRANSPORT=smtp');
    expect(message).toContain('SITE_URL must use https');
    expect(message).toContain('SES_SNS_TOPIC_ARN must be an SNS topic ARN');
    expect(message).not.toContain('short-secret-value');
    expect(message).not.toContain('arn:aws:sns:s3');
  });

  it('refuses real sending while the links in emails would point at an address readers cannot open', () => {
    const smtp = { MAIL_TRANSPORT: 'smtp', SMTP_URL: 'smtp://user:pass@mail.example.com:587' };
    const problemWith = (publicBase: string | undefined): string | null => {
      const env = testEnv(smtp);
      if (publicBase === undefined) delete env.PUBLIC_BASE_URL;
      else env.PUBLIC_BASE_URL = publicBase;
      try {
        loadConfig(env);
        return null;
      } catch (e) {
        expect(e).toBeInstanceOf(ConfigError);
        return (e as ConfigError).message;
      }
    };
    expect(problemWith(undefined)).toContain('PUBLIC_BASE_URL must be the public https address');
    expect(problemWith(undefined)).toContain('it is not set');
    expect(problemWith('http://agent.example.com')).toContain('it must start with https://');
    expect(problemWith('https://localhost:8787')).toContain('localhost is a local name');
    expect(problemWith('https://outreach')).toContain('outreach is a local name');
    expect(problemWith('https://agent.local')).toContain('agent.local is a local name');
    expect(problemWith('https://10.0.0.5')).toContain('10.0.0.5 is a private address');
    expect(problemWith('https://[::1]:8787')).toContain('::1 is a private address');
    expect(problemWith('https://agent.example.com')).toBeNull();
    expect(problemWith('https://agent.example.com/outreach')).toBeNull();
    // The file transport writes emails to disk, so a local address is fine while trying things out.
    const local = testEnv();
    delete local.PUBLIC_BASE_URL;
    expect(loadConfig(local).web.publicBaseUrl).toBe('http://localhost:8787');
  });

  it('never lets the gap between two emails to the same person drop under a week', () => {
    expect(() => testConfig({ MIN_DAYS_BETWEEN_EMAILS: '3' })).toThrow('MIN_DAYS_BETWEEN_EMAILS must be a whole number from 7 to 90');
    expect(() => testConfig({ MIN_DAYS_BETWEEN_EMAILS: '0' })).toThrow(ConfigError);
    expect(testConfig({ MIN_DAYS_BETWEEN_EMAILS: '7' }).rules.minDaysBetweenEmails).toBe(7);
    expect(testConfig({ MIN_DAYS_BETWEEN_EMAILS: '14' }).rules.minDaysBetweenEmails).toBe(14);
    expect(testConfig().rules.minDaysBetweenEmails).toBe(7);
  });

  it('reads the address out of a mailbox', () => {
    expect(addressOf('Example <hello@mail.example.com>')).toBe('hello@mail.example.com');
    expect(addressOf('hello@example.com')).toBe('hello@example.com');
    expect(addressOf('not an address')).toBeNull();
  });
});

describe('tokens and hashes', () => {
  it('accepts a genuine token and rejects tampering, the wrong purpose and expiry', () => {
    const now = Date.UTC(2026, 11, 7, 4, 30);
    const token = signToken(TEST_SECRET, 'approve', { m: 7, h: 'abc' }, { ttlSeconds: 3600, now });
    expect(verifyToken(TEST_SECRET, 'approve', token, now)).toMatchObject({ m: 7, h: 'abc' });
    expect(verifyToken(TEST_SECRET, 'unsubscribe', token, now)).toBeNull();
    expect(verifyToken('another-secret-0123456789abcdef0123456789', 'approve', token, now)).toBeNull();
    expect(verifyToken(TEST_SECRET, 'approve', token, now + 3601_000)).toBeNull();
    const [data, sig] = token.split('.') as [string, string];
    const forged = Buffer.from(JSON.stringify({ m: 8, h: 'abc', p: 'a' })).toString('base64url');
    expect(verifyToken(TEST_SECRET, 'approve', `${forged}.${sig}`, now)).toBeNull();
    expect(verifyToken(TEST_SECRET, 'approve', `${data}.${sig}x`, now)).toBeNull();
    expect(verifyToken(TEST_SECRET, 'approve', 'garbage', now)).toBeNull();
  });

  it('hashes email addresses case-insensitively', () => {
    expect(emailHash(' Priya@Example.COM ')).toBe(emailHash('priya@example.com'));
  });

  it('changes the content hash when any visible word changes', () => {
    const a = newCampaign();
    const b = newCampaign({ paragraphs: ['One.', 'Two!', 'Three.'] });
    expect(contentHash(a, 'f', 's')).not.toBe(contentHash(b, 'f', 's'));
    expect(contentHash(a, 'f', 's')).toBe(contentHash(newCampaign(), 'f', 's'));
  });
});

describe('time and urls', () => {
  it('finds the next Tuesday-to-Thursday 11:00 IST slot', () => {
    const mondayMorning = new Date('2026-12-07T04:30:00Z'); // Mon 10:00 IST
    expect(nextCronRun('0 11 * * 2-4', 'Asia/Kolkata', mondayMorning)?.toISOString()).toBe('2026-12-08T05:30:00.000Z');
    const thursdayNoon = new Date('2026-12-10T06:30:00Z'); // Thu 12:00 IST
    expect(nextCronRun('0 11 * * 2-4', 'Asia/Kolkata', thursdayNoon)?.toISOString()).toBe('2026-12-15T05:30:00.000Z');
  });

  it('reads the local calendar day', () => {
    expect(localDay(new Date('2026-12-07T20:00:00Z'), 'Asia/Kolkata')).toBe('2026-12-08');
  });

  it('checks hosts and adds tracking tags', () => {
    expect(hostAllowed('www.example.com', ['www.example.com'])).toBe(true);
    expect(hostAllowed('evil-example.com', ['*.example.com'])).toBe(false);
    expect(hostAllowed('cdn.example.com', ['*.example.com'])).toBe(true);
    expect(hostAllowed('example.com', ['*.example.com'])).toBe(false);
    expect(urlAllowed('https://user:pw@www.example.com/', ['www.example.com'], { requireHttps: true })).toBe(false);
    expect(urlAllowed('http://www.example.com/', ['www.example.com'], { requireHttps: true })).toBe(false);
    const tagged = new URL(withUtm('https://www.example.com/fabrics?x=1', { source: 's', medium: 'email', campaign: 'c-1' }));
    expect(tagged.searchParams.get('x')).toBe('1');
    expect(tagged.searchParams.get('utm_campaign')).toBe('c-1');
  });
});

describe('store', () => {
  it('creates the database private to this user, and makes an older readable one private', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'emailagent-db-')), 'data');
    const path = join(dir, 'outreach.db');
    const previous = process.umask(0o022); // the usual default, which would leave the files readable by others
    try {
      const store = Store.open(path);
      store.audit('test', 'test.write', null, {}); // a write, so the -wal and -shm files exist too
      expect(statSync(dir).mode & 0o777).toBe(0o700);
      for (const file of [path, `${path}-wal`, `${path}-shm`]) expect(statSync(file).mode & 0o777, file).toBe(0o600);
      store.close();
      chmodSync(path, 0o644);
      Store.open(path).close();
      expect(statSync(path).mode & 0o777).toBe(0o600);
    } finally {
      process.umask(previous);
    }
  });

  it('never lets a re-import re-grant a withdrawn consent, unless the new consent is newer', () => {
    const store = memoryStore();
    const { id } = store.upsertContact({ email: 'Priya@Example.com', segment: 'fashion', name: 'Priya Shah' });
    expect(store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2026-11-01T10:00:00Z', proof: 'form#1' })).toBe('set');
    store.suppress({ email: 'priya@example.com' }, 'unsubscribed', null, 'link');
    expect(store.getConsent(id)?.status).toBe('withdrawn');
    expect(store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2026-11-01T10:00:00Z', proof: 'form#1' })).toBe('kept_withdrawn');
    expect(store.setConsent(id, { status: 'none' })).toBe('kept_withdrawn');
    expect(store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2099-01-01T00:00:00Z', proof: 'form#2' })).toBe('set');
    // Still on the "do not email" list: suppression always wins.
    expect(store.eligibleRecipients('fashion', { minDaysBetweenEmails: 7 })).toEqual([]);
  });

  it('remembers a feature that reached people before its campaign was cancelled, so the repeat gap still holds', () => {
    const store = memoryStore();
    const cfg = testConfig();
    const neverSent = store.createCampaign(newCampaign({ featureId: 'tech-pack', subject: 'Never sent' }));
    cancelCampaign({ store }, neverSent.id, 'cli (asha)', 'Not this week');
    const halfSent = store.createCampaign(newCampaign({ status: 'sending', segment: 'film_ott' }));
    store.insertRecipients(halfSent.id, [1, 2, 3].map((contactId) => ({ contactId, email: `r${contactId}@example.org`, firstName: null, consentAt: null, wave: 1 as const })));
    store.markSent(halfSent.id, 1, 'm1@mail.example.com', localDay(new Date(), 'Asia/Kolkata'));
    cancelCampaign({ store }, halfSent.id, 'cli (asha)', 'Wrong list');
    const sentAt = store.findRecipientByMessageId('m1@mail.example.com')?.sentAt;

    expect(store.lastFeatured()).toEqual([{ featureId: 'fabric-library', segment: 'film_ott', at: sentAt }]);
    expect(store.lastSegment()).toBe('film_ott');
    expect(store.recentSubjects()).toEqual(['Find any fabric in seconds']);
    // The next weekly pick leaves the feature alone for that group for the repeat gap.
    const filmOnly = cfg.segments.filter((sg) => sg.id === 'film_ott');
    const pick = pickNext(loadFeatures(cfg), store.lastFeatured(), filmOnly, { now: new Date(), repeatGapWeeks: 8, lastSegment: store.lastSegment() });
    expect(pick?.feature.id).toBe('consultants');
  });

  it('lists only consented, unsuppressed contacts of the segment, most recently active first', () => {
    const store = memoryStore();
    const add = (email: string, segment: string, status: 'granted' | 'none', activity: string | null): number => {
      const { id } = store.upsertContact({ email, segment, lastActivityAt: activity });
      store.setConsent(id, status === 'granted' ? { status, method: 'form', consentedAt: '2026-10-01T00:00:00Z', proof: 'x' } : { status });
      return id;
    };
    add('old@example.com', 'fashion', 'granted', '2026-01-01T00:00:00Z');
    add('new@example.com', 'fashion', 'granted', '2026-11-30T00:00:00Z');
    add('never@example.com', 'fashion', 'granted', null);
    add('trackb@example.com', 'fashion', 'none', '2026-12-01T00:00:00Z');
    add('film@example.com', 'film_ott', 'granted', null);
    add('bounced@example.com', 'fashion', 'granted', '2026-12-01T00:00:00Z');
    store.suppress({ email: 'bounced@example.com' }, 'hard_bounce');
    const list = store.eligibleRecipients('fashion', { minDaysBetweenEmails: 7 }).map((r) => r.email);
    expect(list).toEqual(['new@example.com', 'old@example.com', 'never@example.com']);
    const summary = store.audienceSummary().find((r) => r.segment === 'fashion');
    expect(summary).toMatchObject({ total: 5, granted: 4, none: 1, suppressed: 1, sendable: 3 });
  });

  it('moves a campaign only from the expected status, and clears approval when content changes', () => {
    const store = memoryStore();
    const c = store.createCampaign(newCampaign());
    expect(store.transition(c.id, ['draft'], 'pending_approval', { approvalRequestedAt: 'now', expiresAt: 'later' })).toBe(true);
    expect(store.transition(c.id, ['draft'], 'pending_approval')).toBe(false);
    const edited = store.updateContent(c.id, {
      content: { ...c, subject: 'A new subject' },
      qa: c.qa,
      writer: 'person',
      status: 'draft',
    });
    expect(edited.status).toBe('draft');
    expect(edited.contentHash).not.toBe(c.contentHash);
    expect(edited.approvalRequestedAt).toBeNull();
    expect(() => store.transition(c.id, ['draft'], 'approved', { ['bogus' as 'sendAt']: 'x' })).toThrow(/Unknown campaign field/);
    store.transition(c.id, ['draft'], 'approved');
    expect(() => store.updateContent(c.id, { content: c, qa: c.qa, writer: 'x', status: 'draft' })).toThrow(/only a draft/);
  });

  it('erases a person but keeps them on the "do not email" list by hash', () => {
    const store = memoryStore();
    const { id } = store.upsertContact({ email: 'gone@example.com', segment: 'fashion' });
    store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2026-10-01T00:00:00Z', proof: 'x' });
    expect(store.eraseContact('GONE@example.com', 'cli:test')).toBe(true);
    expect(store.getContactByEmail('gone@example.com')).toBeNull();
    expect(store.isSuppressed('gone@example.com')).toBe(true);
    expect(store.auditLog()[0]?.action).toBe('contact.erase');
  });

  it('requires a note to restart sending', () => {
    const store = memoryStore();
    store.stopAllSending('complaints over 0.1%', 'system');
    expect(store.sendingStopped().stopped).toBe(true);
    expect(() => store.resumeAllSending('  ', 'cli:me')).toThrow(/note is required/);
    store.resumeAllSending('Checked: one-off complaint from a test address', 'cli:me');
    expect(store.sendingStopped().stopped).toBe(false);
  });
});
