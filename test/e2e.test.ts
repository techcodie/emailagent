/**
 * The whole path, end to end: a website (the test site server), a features file, contacts from a
 * CSV, the offline writer, approval through the web page, two waves on Tuesday, a one-click
 * unsubscribe, a signed SES bounce and the Monday report. Mail goes to memory; the clock is fake.
 */
import { generateKeyPairSync, sign } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Config } from '../src/config.js';
import { importContacts } from '../src/contacts/import.js';
import type { Store } from '../src/db/store.js';
import { normalizeText } from '../src/pipeline/qa.js';
import { draftCampaign } from '../src/pipeline/run.js';
import { buildWeeklyReport } from '../src/report.js';
import { MemoryTransport } from '../src/send/transport.js';
import { runSendTick } from '../src/send/worker.js';
import type { Campaign } from '../src/types.js';
import { buildServer } from '../src/web/server.js';
import { memoryStore, testConfig } from './helpers/config.js';
import { startSiteServer, type SiteServer } from './helpers/site-server.js';

const MONDAY_DRAFT = new Date('2026-12-07T04:30:00.000Z'); // Mon 10:00 IST
const TUESDAY_SLOT = new Date('2026-12-08T05:30:00.000Z'); // Tue 11:00 IST
const minutes = (base: Date, n: number): Date => new Date(base.getTime() + n * 60_000);

const TOPIC = 'arn:aws:sns:ap-south-1:123456789012:ses-events';
const CERT_URL = 'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-0123456789abcdef.pem';
const keys = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const HEADER =
  'email,name,company,role,segment,country,source,last_activity_at,consent_method,consent_at,consent_where,consent_proof,notice_version,consent_wording,topics';
const WORDING = '"Email me about new Example Platform features, about once every two weeks."';
const trackA = (email: string, name: string, segment: string, activity: string): string =>
  `${email},${name},Studio,Designer,${segment},IN,Sign-up form,${activity},form,2026-11-01T10:00:00+05:30,https://www.example.com/signup,form-${email.split('@')[0]},v1,${WORDING},${segment}`;
const trackB = (email: string, name: string, segment: string): string => `${email},${name},Label,Founder,${segment},IN,Trade fair,,,,,,,,`;

// Ten fashion contacts with consent (one is then put on the "do not email" list), two without
// consent (Track B), and two in the other segment.
const FASHION = Array.from({ length: 10 }, (_, i) => `fashion${i + 1}@example.org`);
const CSV = [
  HEADER,
  ...FASHION.map((email, i) => trackA(email, `Reader ${i + 1}`, 'fashion', `2026-11-${String(28 - i).padStart(2, '0')}`)),
  trackB('noconsent1@example.org', 'Neha Kapoor', 'fashion'),
  trackB('noconsent2@example.org', 'Rahul Verma', 'fashion'),
  trackA('film1@example.org', 'Ishaan Bose', 'film_ott', '2026-11-20'),
  trackA('film2@example.org', 'Arjun Mehta', 'film_ott', '2026-11-21'),
].join('\n');
const SUPPRESSED = 'fashion4@example.org';
const ELIGIBLE = FASHION.filter((e) => e !== SUPPRESSED);

function signedBounce(email: string, messageId: string): Record<string, string> {
  const msg: Record<string, string> = {
    Type: 'Notification',
    MessageId: 'e2e-0000-4000-8000-000000000001',
    TopicArn: TOPIC,
    Message: JSON.stringify({
      notificationType: 'Bounce',
      bounce: { bounceType: 'Permanent', bounceSubType: 'General', bouncedRecipients: [{ emailAddress: email, diagnosticCode: 'smtp; 550 5.1.1 user unknown' }] },
      mail: { messageId: 'ses-e2e-1', destination: [email], commonHeaders: { messageId: `<${messageId}>` } },
    }),
    Timestamp: '2026-12-08T08:00:00.000Z',
  };
  const text = ['Message', 'MessageId', 'Timestamp', 'TopicArn', 'Type'].map((k) => `${k}\n${msg[k]}\n`).join('');
  return { ...msg, SignatureVersion: '2', Signature: sign('sha256', Buffer.from(text), keys.privateKey).toString('base64'), SigningCertURL: CERT_URL };
}

describe('end to end: draft, approve, send in waves, unsubscribe, bounce, report', () => {
  let site: SiteServer;
  let cfg: Config;
  let store: Store;
  let app: FastifyInstance;
  const transport = new MemoryTransport();
  const clock = { now: MONDAY_DRAFT };
  const tick = (): ReturnType<typeof runSendTick> => runSendTick({ store, cfg, transport, now: () => clock.now, sleep: async () => undefined });
  const sentToReaders = (): string[] => transport.sent.filter((m) => m.to !== 'approver@example.com').map((m) => m.to);
  let campaign: Campaign;

  beforeAll(async () => {
    process.env.OUTREACH_SILENT = '1';
    site = await startSiteServer();
    const dir = mkdtempSync(join(tmpdir(), 'emailagent-e2e-'));
    const featuresFile = join(dir, 'features.yaml');
    writeFileSync(featuresFile, readFileSync('test/fixtures/features.yaml', 'utf8').replaceAll('https://www.example.com', site.url));
    cfg = testConfig({ SITE_URL: site.url, ALLOW_PRIVATE_FETCH: 'true', FEATURES_FILE: featuresFile, SES_SNS_TOPIC_ARN: TOPIC });
    store = memoryStore();
    app = buildServer({ store, cfg, transport, now: () => clock.now, sns: { fetchCert: async () => keys.publicKey } });
  });

  afterAll(async () => {
    await app.close();
    await site.close();
  });

  it('imports the contacts: Track A can be emailed, Track B is kept but never emailed', () => {
    const report = importContacts(store, CSV, cfg, { actor: 'e2e' });
    expect(report).toMatchObject({ rows: 14, created: 14, trackA: 12, trackB: 2, invalid: [] });
    store.suppress({ email: SUPPRESSED }, 'manual', 'Asked by phone', 'e2e');
    const fashion = store.audienceSummary().find((r) => r.segment === 'fashion');
    expect(fashion).toMatchObject({ total: 12, granted: 10, none: 2, suppressed: 1, sendable: 9 });
  });

  it('drafts on Monday from the live page and emails the approver', async () => {
    const result = await draftCampaign(
      { store, cfg, llm: null, transport, now: () => clock.now },
      { kind: 'weekly', actor: 'scheduler', requestApproval: true },
    );
    expect(result.outcome).toBe('pending_approval');
    if (!result.campaign) throw new Error('no campaign');
    campaign = result.campaign;
    expect(campaign).toMatchObject({ featureId: 'fabric-library', segment: 'fashion', status: 'pending_approval', linkUrl: `${site.url}/fabrics` });
    expect(campaign.qa.verdict).toBe('pass');
    // Every fact's whole quote is on the real page, read here without the product's own extractor.
    const html = await (await fetch(`${site.url}/fabrics`)).text();
    const pageText = normalizeText(
      html
        .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'"),
    );
    expect(campaign.facts.length).toBeGreaterThanOrEqual(2);
    for (const fact of campaign.facts) expect(pageText).toContain(normalizeText(fact.quote));

    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]?.to).toBe('approver@example.com');
    expect(transport.sent[0]?.text).toContain('Would go to: 9 people');
  });

  it('shows the approval page on GET without changing anything, then approves on POST', async () => {
    const path = /https:\/\/agent\.example\.com(\/approve\/[\w.-]+)/.exec(transport.sent[0]?.text ?? '')?.[1];
    if (!path) throw new Error('no approval link');

    const page = await app.inject({ method: 'GET', url: path });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain(campaign.subject.replace(/&/g, '&amp;'));
    expect(store.requireCampaign(campaign.id).status).toBe('pending_approval');

    clock.now = minutes(MONDAY_DRAFT, 45);
    const approved = await app.inject({ method: 'POST', url: path, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'action=approve&note=Reads+well' });
    expect(approved.statusCode).toBe(200);
    expect(store.requireCampaign(campaign.id)).toMatchObject({ status: 'approved', approvedBy: 'approver@example.com', sendAt: TUESDAY_SLOT.toISOString() });
    expect(store.countQueued(campaign.id, 1)).toBe(1);
    expect(store.countQueued(campaign.id, 2)).toBe(8);
  });

  it('sends nothing before the Tuesday slot, wave 1 at the slot and wave 2 two hours later', async () => {
    for (const at of [minutes(MONDAY_DRAFT, 50), minutes(TUESDAY_SLOT, -1)]) {
      clock.now = at;
      await tick();
      expect(sentToReaders()).toEqual([]);
    }

    clock.now = TUESDAY_SLOT;
    await tick();
    expect(sentToReaders()).toEqual(['fashion1@example.org']); // the most recently active
    expect(store.requireCampaign(campaign.id).status).toBe('sending');

    clock.now = minutes(TUESDAY_SLOT, 60);
    await tick();
    expect(sentToReaders()).toHaveLength(1);

    clock.now = minutes(TUESDAY_SLOT, 120);
    await tick();
    const sent = sentToReaders();
    expect([...sent].sort()).toEqual([...ELIGIBLE].sort());
    expect(new Set(sent).size).toBe(sent.length);
    expect(store.requireCampaign(campaign.id).status).toBe('sent');

    clock.now = minutes(TUESDAY_SLOT, 180);
    await tick();
    expect(sentToReaders()).toHaveLength(ELIGIBLE.length);
    for (const nobody of [SUPPRESSED, 'noconsent1@example.org', 'noconsent2@example.org', 'film1@example.org', 'film2@example.org']) {
      expect(sent).not.toContain(nobody);
    }

    const message = transport.sent.find((m) => m.to === 'fashion2@example.org');
    expect(message?.subject).toBe(campaign.subject);
    expect(message?.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(message?.html).toContain('Hi Reader,');
    expect(message?.html).toContain('https://agent.example.com/c/');
  });

  it('unsubscribes with one click from the List-Unsubscribe address of a sent email', async () => {
    const message = transport.sent.find((m) => m.to === 'fashion2@example.org');
    const header = message?.headers['List-Unsubscribe'] ?? '';
    const path = /^<https:\/\/agent\.example\.com(\/u\/[\w.-]+)>$/.exec(header)?.[1];
    if (!path) throw new Error(`unexpected List-Unsubscribe header: ${header}`);

    const res = await app.inject({ method: 'POST', url: path, headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: 'List-Unsubscribe=One-Click' });
    expect(res.statusCode).toBe(200);
    expect(store.isSuppressed('fashion2@example.org')).toBe(true);
    expect(store.campaignStats(campaign.id).unsubscribes).toBe(1);
  });

  it('records a signed SES hard bounce against the right send', async () => {
    const recipient = store.findLatestSentRecipientByEmail('fashion3@example.org');
    if (!recipient?.messageId) throw new Error('no message id');
    const res = await app.inject({
      method: 'POST',
      url: '/webhooks/ses',
      headers: { 'content-type': 'text/plain; charset=UTF-8' },
      payload: JSON.stringify(signedBounce('fashion3@example.org', recipient.messageId)),
    });
    expect(res.statusCode).toBe(200);
    expect(store.isSuppressed('fashion3@example.org')).toBe(true);
    expect(store.campaignStats(campaign.id).hardBounces).toBe(1);
  });

  it("puts the campaign's own numbers in the weekly report", () => {
    const stats = store.campaignStats(campaign.id);
    expect(stats).toMatchObject({ total: 9, sent: 9, queued: 0, failed: 0, hardBounces: 1, unsubscribes: 1, complaints: 0 });
    const report = buildWeeklyReport(store, cfg, minutes(TUESDAY_SLOT, 240));
    expect(report.text).toContain(`#${campaign.id} fabric-library to Fashion designers and labels`);
    expect(report.text).toContain(`Sent ${stats.sent}, failed ${stats.failed}, skipped ${stats.skipped}`);
    expect(report.text).toContain(`Hard bounces ${stats.hardBounces} (`);
    expect(report.text).toContain(`Complaints ${stats.complaints} (`);
    expect(report.text).toContain(`Unsubscribes ${stats.unsubscribes} (`);
    expect(report.text).toContain(`Clicks ${stats.clicks}, unique ${stats.uniqueClicks}`);
  });
});
