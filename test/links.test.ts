import { beforeAll, describe, expect, it } from 'vitest';
import type { Store } from '../src/db/store.js';
import {
  PREVIEW_UNSUBSCRIBE_PATH,
  clickUrl,
  handleClick,
  handleUnsubscribe,
  maskEmail,
  trackedDestination,
  unsubscribeUrl,
} from '../src/links.js';
import type { NewCampaign } from '../src/types.js';
import { emailHash, signToken } from '../src/util/crypto.js';
import { TEST_SECRET, memoryStore, testConfig } from './helpers/config.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

const cfg = testConfig();

function newCampaign(overrides: Partial<NewCampaign> = {}): NewCampaign {
  return {
    runId: null,
    featureId: 'fabric-library',
    segment: 'fashion',
    status: 'sent',
    subject: 'Find any fabric in seconds',
    preheader: 'Search by colour, weave and weight',
    paragraphs: ['One.', 'Two.', 'Three.'],
    linkText: 'Open the fabric library',
    linkUrl: 'https://www.example.com/fabrics?ref=menu',
    image: null,
    facts: [],
    claimMap: [],
    qa: { verdict: 'pass', checks: [], ai: null, checkedAt: '2026-12-07T04:30:00.000Z' },
    writer: 'offline-template',
    ...overrides,
  };
}

/** A consenting contact who received campaign `campaignId`. */
function setUp(): { store: Store; contactId: number; campaignId: number } {
  const store = memoryStore();
  const { id: contactId } = store.upsertContact({ email: 'Priya@Example.com', segment: 'fashion', name: 'Priya Shah' });
  store.setConsent(contactId, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form#1' });
  const campaign = store.createCampaign(newCampaign());
  store.insertRecipients(campaign.id, [{ contactId, email: 'priya@example.com', firstName: 'Priya', consentAt: null, wave: 1 }]);
  store.markSent(campaign.id, contactId, 'm1@mail.example.com', '2026-12-08');
  return { store, contactId, campaignId: campaign.id };
}

function tokenOf(url: string, prefix: string): string {
  expect(url.startsWith(`https://agent.example.com${prefix}`)).toBe(true);
  return url.slice(`https://agent.example.com${prefix}`.length);
}

describe('unsubscribe links', () => {
  it('unsubscribes with one click, withdraws consent, and records it once', () => {
    const { store, contactId, campaignId } = setUp();
    const token = tokenOf(unsubscribeUrl(cfg, { contactId, email: 'priya@example.com' }), '/u/');

    expect(handleUnsubscribe({ store, cfg }, token, 'one_click')).toEqual({ ok: true, maskedEmail: 'p****@example.com', already: false });
    expect(store.isSuppressed('PRIYA@example.com')).toBe(true);
    expect(store.suppressionCounts().unsubscribed).toBe(1);
    expect(store.getConsent(contactId)).toMatchObject({ status: 'withdrawn', withdrawalMethod: 'unsubscribe_one_click' });
    expect(store.campaignStats(campaignId).unsubscribes).toBe(1);
    const audit = store.auditLog().find((a) => a.action === 'contact.unsubscribe');
    expect(audit?.detail).toEqual({ contactId });
    expect(JSON.stringify(store.auditLog())).not.toContain('priya@');

    // The same link again: nothing new is written.
    expect(handleUnsubscribe({ store, cfg }, token, 'page')).toEqual({ ok: true, maskedEmail: 'p****@example.com', already: true });
    expect(store.auditLog().filter((a) => a.action === 'contact.unsubscribe')).toHaveLength(1);
    expect(store.campaignStats(campaignId).unsubscribes).toBe(1);
  });

  it('still works after the contact was erased, without revealing anything', () => {
    const { store, contactId } = setUp();
    const token = tokenOf(unsubscribeUrl(cfg, { contactId, email: 'priya@example.com' }), '/u/');
    store.eraseContact('priya@example.com', 'cli:test');
    expect(handleUnsubscribe({ store, cfg }, token, 'one_click')).toEqual({ ok: true, maskedEmail: 'your address', already: true });
  });

  it('refuses tampered tokens, tokens for another purpose and the preview address', () => {
    const { store, contactId, campaignId } = setUp();
    const token = tokenOf(unsubscribeUrl(cfg, { contactId, email: 'priya@example.com' }), '/u/');
    const [data, sig] = token.split('.') as [string, string];
    const forged = Buffer.from(JSON.stringify({ c: contactId + 1, h: emailHash('other@example.com'), p: 'u' })).toString('base64url');
    const click = tokenOf(clickUrl(cfg, campaignId, contactId), '/c/');
    const otherSecret = signToken('another-secret-0123456789abcdef0123456789', 'unsubscribe', { c: contactId, h: emailHash('priya@example.com') });
    for (const bad of [`${forged}.${sig}`, `${data}.${sig}x`, click, otherSecret, PREVIEW_UNSUBSCRIBE_PATH.slice(3), 'garbage', '']) {
      expect(handleUnsubscribe({ store, cfg }, bad, 'one_click')).toEqual({ ok: false });
    }
    expect(store.isSuppressed('priya@example.com')).toBe(false);
    expect(store.getConsent(contactId)?.status).toBe('granted');
    expect(PREVIEW_UNSUBSCRIBE_PATH).toBe('/u/preview');
  });

  it('never expires', () => {
    const { store, contactId } = setUp();
    // Same payload shape our links use, with no expiry field.
    const token = signToken(TEST_SECRET, 'unsubscribe', { c: contactId, h: emailHash('priya@example.com') });
    expect(tokenOf(unsubscribeUrl(cfg, { contactId, email: 'priya@example.com' }), '/u/')).toBe(token);
    expect(JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString())).not.toHaveProperty('x');
    expect(handleUnsubscribe({ store, cfg }, token, 'page')).toMatchObject({ ok: true });
  });
});

describe('click links', () => {
  it('records the click and redirects to the campaign link with tracking tags', () => {
    const { store, contactId, campaignId } = setUp();
    const token = tokenOf(clickUrl(cfg, campaignId, contactId), '/c/');
    const result = handleClick({ store, cfg }, token);
    expect(result).not.toBeNull();
    const location = new URL(result?.location ?? '');
    expect(location.origin + location.pathname).toBe('https://www.example.com/fabrics');
    expect(location.searchParams.get('ref')).toBe('menu');
    expect(location.searchParams.get('utm_source')).toBe('feature-email');
    expect(location.searchParams.get('utm_medium')).toBe('email');
    expect(location.searchParams.get('utm_campaign')).toBe(`fabric-library-${campaignId}`);
    expect(location.searchParams.get('utm_content')).toBe('fashion');
    expect(result?.location).toBe(trackedDestination(cfg, store.requireCampaign(campaignId)));

    handleClick({ store, cfg }, token);
    expect(store.campaignStats(campaignId)).toMatchObject({ clicks: 2, uniqueClicks: 1 });
    expect(store.hasClicked(campaignId, contactId)).toBe(true);
  });

  it('redirects only to the campaign\'s own link', () => {
    const { store, contactId, campaignId } = setUp();
    const forgedPayload = Buffer.from(JSON.stringify({ m: campaignId, c: contactId, p: 'k', url: 'https://evil.example.net' })).toString('base64url');
    const sig = tokenOf(clickUrl(cfg, campaignId, contactId), '/c/').split('.')[1] ?? '';
    expect(handleClick({ store, cfg }, `${forgedPayload}.${sig}`)).toBeNull();
    expect(handleClick({ store, cfg }, tokenOf(unsubscribeUrl(cfg, { contactId, email: 'priya@example.com' }), '/u/'))).toBeNull();
    expect(handleClick({ store, cfg }, tokenOf(clickUrl(cfg, 999, contactId), '/c/'))).toBeNull();

    // Even if the stored link were changed to another site, the click goes nowhere.
    store.db.prepare('UPDATE campaigns SET link_url = ? WHERE id = ?').run('https://evil.example.net/phish', campaignId);
    expect(handleClick({ store, cfg }, tokenOf(clickUrl(cfg, campaignId, contactId), '/c/'))).toBeNull();
    expect(store.campaignStats(campaignId).clicks).toBe(0);
  });
});

describe('maskEmail', () => {
  it('shows only the first letter and the domain', () => {
    expect(maskEmail('Priya@Example.com')).toBe('p****@example.com');
    expect(maskEmail('a@b.co')).toBe('a****@b.co');
    expect(maskEmail('no-at-sign')).toBe('****');
  });
});
