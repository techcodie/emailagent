import { generateKeyPairSync, sign } from 'node:crypto';
import { connect } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { requestApproval } from '../src/approval.js';
import type { Config } from '../src/config.js';
import type { Store } from '../src/db/store.js';
import { clickUrl, trackedDestination, unsubscribeUrl } from '../src/links.js';
import { MemoryTransport } from '../src/send/transport.js';
import type { Campaign, NewCampaign } from '../src/types.js';
import { formatLocal } from '../src/util/time.js';
import { buildServer } from '../src/web/server.js';
import { memoryStore, testConfig } from './helpers/config.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

// Monday 7 Dec 2026, 10:00 IST; the next send slot is Tuesday 11:00 IST.
const MONDAY = new Date('2026-12-07T04:30:00.000Z');
const CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src https: data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
const ADMIN = `Basic ${Buffer.from('admin:correct-horse-battery').toString('base64')}`;
const ORIGIN = 'https://agent.example.com';
const FORM = { 'content-type': 'application/x-www-form-urlencoded' };

function newCampaign(overrides: Partial<NewCampaign> = {}): NewCampaign {
  return {
    runId: null,
    featureId: 'fabric-library',
    segment: 'fashion',
    status: 'draft',
    subject: 'Find any fabric in seconds',
    preheader: 'Search by colour, weave and weight',
    paragraphs: ['The fabric library lists fabrics from mills.', 'You can search by colour and weave.', 'Shortlists can be shared.'],
    linkText: 'Open the fabric library',
    linkUrl: 'https://www.example.com/fabrics',
    image: { id: 'fabric-grid', url: 'https://www.example.com/email/fabric-grid.png', alt: 'The fabric library showing swatches in a grid' },
    facts: [{ id: 'f1', fact: 'You can search by colour and weave.', quote: 'You can search the library by colour, weave, weight' }],
    claimMap: [{ sentence: 'You can search by colour and weave.', factIds: ['f1'] }],
    qa: {
      verdict: 'pass',
      checks: [{ level: 'warn', code: 'writer_note', message: 'Written without AI by the offline template.' }],
      ai: { verdict: 'pass', issues: ['Paragraph 3 could say more.'], model: 'claude-opus-5-5' },
      checkedAt: '2026-12-07T04:00:00.000Z',
    },
    writer: 'offline-template',
    ...overrides,
  };
}

interface Setup {
  app: FastifyInstance;
  store: Store;
  cfg: Config;
  transport: MemoryTransport;
  clock: { now: Date };
  readers: number[];
}

const opened: FastifyInstance[] = [];
afterEach(async () => {
  while (opened.length > 0) await opened.pop()?.close();
});

function setUp(env: Record<string, string> = {}, extra: { rateLimitPerMinute?: number; fetchCert?: (url: string) => Promise<string> } = {}): Setup {
  const cfg = testConfig(env);
  const store = memoryStore();
  const transport = new MemoryTransport();
  const clock = { now: MONDAY };
  const readers: number[] = [];
  for (let i = 1; i <= 3; i += 1) {
    const { id } = store.upsertContact({ email: `reader${i}@example.org`, segment: 'fashion', name: 'Asha Rao', lastActivityAt: '2026-12-01T00:00:00Z' });
    store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form-1' });
    readers.push(id);
  }
  const app = buildServer({
    store,
    cfg,
    transport,
    now: () => clock.now,
    ...(extra.rateLimitPerMinute !== undefined ? { rateLimitPerMinute: extra.rateLimitPerMinute } : {}),
    ...(extra.fetchCert ? { sns: { fetchCert: extra.fetchCert } } : {}),
  });
  opened.push(app);
  return { app, store, cfg, transport, clock, readers };
}

/** Sends one request over a plain socket (for targets inject cannot send) and returns the status code. */
async function rawStatus(app: FastifyInstance, requestLine: string, headers: readonly string[] = []): Promise<number> {
  if (!app.server.listening) await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  if (address === null || typeof address === 'string') throw new Error('the server has no port');
  return new Promise((resolve, reject) => {
    const socket = connect(address.port, '127.0.0.1');
    let data = '';
    socket.setEncoding('utf8');
    socket.on('data', (chunk: string) => {
      data += chunk;
    });
    socket.on('error', reject);
    socket.on('end', () => {
      const status = /^HTTP\/1\.1 (\d{3})/.exec(data)?.[1];
      if (status) resolve(Number(status));
      else reject(new Error(`no status line in: ${data.slice(0, 80)}`));
    });
    socket.end([requestLine, 'Host: agent.example.com', 'Connection: close', ...headers, '', ''].join('\r\n'));
  });
}

/** A pending campaign and the path of the approval link mailed to the approver. */
async function pending(s: Setup, overrides: Partial<NewCampaign> = {}): Promise<{ campaign: Campaign; path: string }> {
  const created = s.store.createCampaign(newCampaign(overrides));
  s.transport.sent.length = 0;
  await requestApproval({ store: s.store, cfg: s.cfg, transport: s.transport, now: MONDAY }, created.id, 'test');
  const path = /https:\/\/agent\.example\.com(\/approve\/[\w.-]+)/.exec(s.transport.sent[0]?.text ?? '')?.[1];
  if (!path) throw new Error('no approval link in the email');
  return { campaign: s.store.requireCampaign(created.id), path };
}

describe('approval page', () => {
  it('shows everything the approver needs, and GET changes nothing', async () => {
    const s = setUp();
    const { campaign, path } = await pending(s);
    const res = await s.app.inject({ method: 'GET', url: path });

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['content-security-policy']).toBe(CSP);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toBe('no-store');
    const html = res.body;
    expect(html).toContain('Find any fabric in seconds');
    expect(html).toContain('Fabric library (fabric-library)');
    expect(html).toContain('Fashion designers and labels');
    expect(html).toMatch(/<iframe[^>]*sandbox=""[^>]*width="600"/);
    expect(html).toMatch(/<iframe[^>]*sandbox=""[^>]*width="375"/);
    expect(html).toContain('srcdoc=');
    expect(html).toContain('Hi Priya,');
    expect(html).toContain(formatLocal(new Date('2026-12-08T05:30:00.000Z'), s.cfg.schedule.timezone));
    expect(html).toContain('Wave 1: the 1 most recently active (10%)');
    expect(html).toContain('Paragraph 3 could say more.');
    expect(html).toContain('You can search the library by colour, weave, weight');
    expect(html).toContain('name="action" value="approve"');
    expect(html).toContain('name="action" value="reject"');
    expect(html).toMatch(/<textarea[^>]*name="note"[^>]*required/);

    expect(s.store.requireCampaign(campaign.id).status).toBe('pending_approval');
    expect(s.store.countQueued(campaign.id)).toBe(0);
    // A HEAD request (link scanners) changes nothing either.
    expect((await s.app.inject({ method: 'HEAD', url: path })).statusCode).toBe(200);
    expect(s.store.requireCampaign(campaign.id).status).toBe('pending_approval');
  });

  it('fits a phone: the previews shrink, nothing has a fixed width, and the buttons are easy to tap', async () => {
    const s = setUp();
    const { path } = await pending(s);
    const html = (await s.app.inject({ method: 'GET', url: path })).body;
    const css = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';

    expect(html).toContain('<meta name="viewport" content="width=device-width, initial-scale=1">');
    // Each preview frame fills its column, up to its design width plus its two 1 px borders.
    const frames = html.match(/<iframe[^>]*>/g) ?? [];
    expect(frames).toHaveLength(2);
    expect(frames[0]).toContain('style="width:100%;max-width:377px"');
    expect(frames[1]).toContain('style="width:100%;max-width:602px"');
    // No inline style sets a fixed pixel width or switches max-width off (the email inside srcdoc is escaped).
    for (const [, style] of html.matchAll(/style="([^"]*)"/g)) {
      expect(style).not.toMatch(/(^|[;\s])(min-)?width:\s*\d+px/);
      expect(style).not.toMatch(/max-width:\s*none/);
    }
    expect(css).not.toMatch(/max-width:\s*none/);
    expect(css).toContain('.previews { display: grid; grid-template-columns: minmax(0, 1fr);');
    expect(css).toMatch(/figure \{[^}]*min-width: 0/);
    expect(css).toMatch(/iframe \{[^}]*max-width: 100%/);
    // Buttons and fields are at least 44 px tall; nothing depends on hover, and nothing moves.
    expect(Number(/button \{[^}]*min-height: (\d+)px/.exec(css)?.[1])).toBeGreaterThanOrEqual(44);
    expect(Number(/textarea \{[^}]*min-height: (\d+)px/.exec(css)?.[1])).toBeGreaterThanOrEqual(44);
    expect(css).not.toContain(':hover');
    expect(css).not.toMatch(/transition:(?!\s*none)/);
    expect(css).not.toMatch(/animation:(?!\s*none)/);
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('approves on POST, as the approver named in the link, and only once', async () => {
    const s = setUp();
    const { campaign, path } = await pending(s);
    const res = await s.app.inject({ method: 'POST', url: path, headers: FORM, payload: 'action=approve&note=Looks+good' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Approved');
    const approved = s.store.requireCampaign(campaign.id);
    expect(approved).toMatchObject({ status: 'approved', approvedBy: 'approver@example.com', decisionNote: 'Looks good', sendAt: '2026-12-08T05:30:00.000Z' });
    expect(s.store.countQueued(campaign.id)).toBe(3);

    const again = await s.app.inject({ method: 'POST', url: path, headers: FORM, payload: 'action=approve' });
    expect(again.statusCode).toBe(409);
    expect(again.body).toContain('already approved by approver@example.com');
    expect(s.store.auditLog({ campaignId: campaign.id }).filter((a) => a.action === 'campaign.approve')).toHaveLength(1);
  });

  it('shows the waves of the first sending day, which the warm-up cap limits, as the approval locks them', async () => {
    const s = setUp({ WARMUP_DAILY_CAPS: '10' });
    for (let i = 4; i <= 25; i += 1) {
      const { id } = s.store.upsertContact({ email: `reader${i}@example.org`, segment: 'fashion' });
      s.store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form-1' });
    }
    const { campaign, path } = await pending(s);
    const html = (await s.app.inject({ method: 'GET', url: path })).body;
    expect(html).toContain('Wave 1: the 1 most recently active (10%) at the send slot.');
    expect(html).toContain('Wave 2: the other 9, 120 minutes later');
    expect(html).toContain('At most 10 emails go out that day; the other 15 continue at the next send slots');

    const res = await s.app.inject({ method: 'POST', url: path, headers: FORM, payload: 'action=approve' });
    expect(res.body).toContain('wave 1 goes to 1 person; the other 24 follow after the 120-minute bounce and complaint check');
    expect(s.store.countQueued(campaign.id, 1)).toBe(1);
  });

  it('names who wrote the draft when no AI review ran', async () => {
    const s = setUp();
    const noAi = { ...newCampaign().qa, ai: null };
    const client = await pending(s, { writer: 'mcp-client', qa: noAi });
    const page = await s.app.inject({ method: 'GET', url: client.path });
    expect(page.body).toContain('No AI review: an MCP client wrote this draft and this server has no AI model');
    expect(page.body).not.toContain('the offline template wrote this draft');

    const template = await pending(s, { writer: 'offline-template', qa: noAi, subject: 'Another fabric email' });
    expect((await s.app.inject({ method: 'GET', url: template.path })).body).toContain('the offline template wrote this draft');
  });

  it('refuses a link whose email changed after it was made', async () => {
    const s = setUp();
    const { campaign, path } = await pending(s);
    s.store.updateContent(campaign.id, {
      content: { ...newCampaign(), subject: 'A different subject' },
      qa: campaign.qa,
      writer: 'person',
      status: 'draft',
    });
    for (const method of ['GET', 'POST'] as const) {
      const res = await s.app.inject({ method, url: path, headers: FORM, payload: method === 'POST' ? 'action=approve' : undefined });
      expect(res.statusCode).toBe(409);
      expect(res.body).toContain('This email changed');
    }
    expect(s.store.requireCampaign(campaign.id).status).toBe('draft');
  });

  it('needs a note to reject, and reports expired and invalid links', async () => {
    const s = setUp();
    const { campaign, path } = await pending(s);
    const noNote = await s.app.inject({ method: 'POST', url: path, headers: FORM, payload: 'action=reject&note=' });
    expect(noNote.statusCode).toBe(400);
    expect(noNote.body).toContain('Write a short note');
    expect(s.store.requireCampaign(campaign.id).status).toBe('pending_approval');

    const rejected = await s.app.inject({ method: 'POST', url: path, headers: FORM, payload: 'action=reject&note=Wrong+feature+this+week' });
    expect(rejected.statusCode).toBe(200);
    expect(rejected.body).toContain('Rejected');
    expect(s.store.requireCampaign(campaign.id)).toMatchObject({ status: 'rejected', decisionNote: 'Wrong feature this week' });

    const second = await pending(s, { subject: 'Another fabric email' });
    s.clock.now = new Date(MONDAY.getTime() + 73 * 3_600_000);
    const expired = await s.app.inject({ method: 'GET', url: second.path });
    expect(expired.statusCode).toBe(410);
    expect(expired.body).toContain('expired');

    const bad = await s.app.inject({ method: 'GET', url: '/approve/not-a-token' });
    expect(bad.statusCode).toBe(404);
    expect(bad.body).toContain('This link does not work');
  });
});

describe('unsubscribe and click links', () => {
  it('asks before unsubscribing on GET, and one-click POST unsubscribes with any body', async () => {
    const s = setUp();
    const email = 'reader1@example.org';
    const path = new URL(unsubscribeUrl(s.cfg, { contactId: s.readers[0] ?? 0, email })).pathname;

    const page = await s.app.inject({ method: 'GET', url: path });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain('r****@example.org');
    expect(page.body).not.toContain(email);
    expect(page.body).toContain(`action="${path}"`);
    expect(s.store.isSuppressed(email)).toBe(false);

    const oneClick = await s.app.inject({ method: 'POST', url: path, headers: FORM, payload: 'List-Unsubscribe=One-Click' });
    expect(oneClick.statusCode).toBe(200);
    expect(oneClick.body).toContain('You are unsubscribed');
    expect(s.store.isSuppressed(email)).toBe(true);
    expect(s.store.getConsent(s.readers[0] ?? 0)?.status).toBe('withdrawn');

    // Repeats, odd content types and empty bodies all answer 200.
    for (const headers of [{ 'content-type': 'text/plain; charset=nonsense;;' }, { 'content-type': 'multipart/form-data; boundary=x' }, {}]) {
      const res = await s.app.inject({ method: 'POST', url: path, headers, payload: '--x--' });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('You are unsubscribed');
    }
    expect((await s.app.inject({ method: 'POST', url: path })).statusCode).toBe(200);
    expect(s.store.suppressionCounts().unsubscribed).toBe(1);

    const bad = await s.app.inject({ method: 'POST', url: '/u/forged.token', headers: FORM, payload: 'List-Unsubscribe=One-Click' });
    expect(bad.statusCode).toBe(404);
  });

  it('says the preview unsubscribe link is a preview and changes nothing', async () => {
    const s = setUp();
    for (const method of ['GET', 'POST'] as const) {
      const res = await s.app.inject({ method, url: '/u/preview', headers: FORM, payload: method === 'POST' ? 'List-Unsubscribe=One-Click' : undefined });
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('This is a preview');
    }
    expect(Object.values(s.store.suppressionCounts()).every((n) => n === 0)).toBe(true);
  });

  it('counts a click and redirects to the feature page, or shows 404 for a bad token', async () => {
    const s = setUp();
    const campaign = s.store.createCampaign(newCampaign({ status: 'sending' }));
    const path = new URL(clickUrl(s.cfg, campaign.id, s.readers[0] ?? 0)).pathname;
    const res = await s.app.inject({ method: 'GET', url: path });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(trackedDestination(s.cfg, campaign));
    expect(s.store.campaignStats(campaign.id).clicks).toBe(1);

    const bad = await s.app.inject({ method: 'GET', url: '/c/forged.token' });
    expect(bad.statusCode).toBe(404);
    expect(bad.body).toContain('This link does not work');
  });

  it('limits requests per address and caps the body size', async () => {
    const s = setUp({}, { rateLimitPerMinute: 3 });
    const codes: number[] = [];
    for (let i = 0; i < 4; i += 1) codes.push((await s.app.inject({ method: 'GET', url: '/c/forged.token', remoteAddress: '203.0.113.9' })).statusCode);
    expect(codes).toEqual([404, 404, 404, 429]);
    expect((await s.app.inject({ method: 'GET', url: '/c/forged.token', remoteAddress: '203.0.113.10' })).statusCode).toBe(404);
    expect((await s.app.inject({ method: 'GET', url: '/health', remoteAddress: '203.0.113.9' })).statusCode).toBe(200);

    const big = await s.app.inject({ method: 'POST', url: '/u/preview', headers: FORM, payload: 'x'.repeat(70 * 1024), remoteAddress: '203.0.113.11' });
    expect(big.statusCode).toBe(413);
  });

  it('limits by the route matched, so encoded paths spend the same budget', async () => {
    const s = setUp({}, { rateLimitPerMinute: 3 });
    for (const [plain, encoded] of [['/c/forged.token', '/%63/forged.token'], ['/u/forged.token', '/%75/forged.token'], ['/approve/forged.token', '/%61pprove/forged.token']] as const) {
      const codes: number[] = [];
      for (const url of [plain, encoded, encoded, encoded]) codes.push((await s.app.inject({ method: 'GET', url, remoteAddress: '203.0.113.20' })).statusCode);
      expect(codes.slice(0, 3)).toEqual([404, 404, 404]);
      expect(codes[3]).toBe(429);
    }
  });

  it('never refuses a one-click unsubscribe from a busy mail provider address', async () => {
    const s = setUp({}, { rateLimitPerMinute: 3 });
    const provider = '209.85.220.41';
    for (let i = 0; i < 4; i += 1) await s.app.inject({ method: 'GET', url: '/c/forged.token', remoteAddress: provider });
    expect((await s.app.inject({ method: 'GET', url: '/c/forged.token', remoteAddress: provider })).statusCode).toBe(429);

    for (const [index, contactId] of s.readers.entries()) {
      const path = new URL(unsubscribeUrl(s.cfg, { contactId, email: `reader${index + 1}@example.org` })).pathname;
      const res = await s.app.inject({ method: 'POST', url: path, headers: FORM, payload: 'List-Unsubscribe=One-Click', remoteAddress: provider });
      expect(res.statusCode).toBe(200);
    }
    const again = new URL(unsubscribeUrl(s.cfg, { contactId: s.readers[0] ?? 0, email: 'reader1@example.org' })).pathname;
    expect((await s.app.inject({ method: 'POST', url: again, headers: FORM, payload: 'List-Unsubscribe=One-Click', remoteAddress: provider })).statusCode).toBe(200);
    expect(s.store.suppressionCounts().unsubscribed).toBe(3);
  });
});

describe('admin page', () => {
  it('is off without ADMIN_PASSWORD and needs Basic auth when on', async () => {
    const off = setUp({ ADMIN_PASSWORD: '' });
    expect((await off.app.inject({ method: 'GET', url: '/admin', headers: { authorization: ADMIN } })).statusCode).toBe(404);

    const s = setUp();
    const none = await s.app.inject({ method: 'GET', url: '/admin' });
    expect(none.statusCode).toBe(401);
    expect(none.headers['www-authenticate']).toContain('Basic');
    const wrong = `Basic ${Buffer.from('admin:wrong-password-here').toString('base64')}`;
    expect((await s.app.inject({ method: 'GET', url: '/admin', headers: { authorization: wrong } })).statusCode).toBe(401);
    const otherUser = `Basic ${Buffer.from('root:correct-horse-battery').toString('base64')}`;
    expect((await s.app.inject({ method: 'GET', url: '/admin', headers: { authorization: otherUser } })).statusCode).toBe(401);

    s.store.createCampaign(newCampaign());
    const ok = await s.app.inject({ method: 'GET', url: '/admin', headers: { authorization: ADMIN } });
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toContain('Find any fabric in seconds');
    expect(ok.body).not.toContain('correct-horse-battery');
    expect(ok.body).not.toContain(s.cfg.tokenSecret);
    expect(ok.headers['referrer-policy']).toBe('same-origin');
    expect(ok.headers['content-security-policy']).toBe(CSP);
  });

  it('accepts form posts only from its own origin, and records who acted', async () => {
    const s = setUp();
    const stop = (headers: Record<string, string>): Promise<{ statusCode: number; headers: Record<string, unknown> }> =>
      s.app.inject({ method: 'POST', url: '/admin/stop', headers: { authorization: ADMIN, ...FORM, ...headers }, payload: 'name=Asha&reason=Checking+a+complaint' });

    expect((await stop({})).statusCode).toBe(403);
    expect((await stop({ origin: 'https://evil.example' })).statusCode).toBe(403);
    expect((await stop({ origin: 'null' })).statusCode).toBe(403);
    expect(s.store.sendingStopped().stopped).toBe(false);

    const done = await stop({ origin: ORIGIN });
    expect(done.statusCode).toBe(303);
    expect(done.headers.location).toBe('/admin?done=stopped');
    expect(s.store.sendingStopped()).toMatchObject({ stopped: true, reason: 'Checking a complaint' });
    expect(s.store.auditLog()[0]).toMatchObject({ actor: 'admin page (Asha)', action: 'sending.stop_all' });

    const noNote = await s.app.inject({ method: 'POST', url: '/admin/resume', headers: { authorization: ADMIN, ...FORM, referer: `${ORIGIN}/admin` }, payload: 'name=Asha&note=' });
    expect(noNote.statusCode).toBe(400);
    const resumed = await s.app.inject({ method: 'POST', url: '/admin/resume', headers: { authorization: ADMIN, ...FORM, referer: `${ORIGIN}/admin` }, payload: 'name=Asha&note=Complaint+was+a+test' });
    expect(resumed.statusCode).toBe(303);
    expect(s.store.sendingStopped().stopped).toBe(false);
  });

  it('pauses, resumes and cancels a campaign from its page', async () => {
    const s = setUp();
    const campaign = s.store.createCampaign(newCampaign({ status: 'approved' }));
    const headers = { authorization: ADMIN, ...FORM, origin: ORIGIN };
    const page = await s.app.inject({ method: 'GET', url: `/admin/campaigns/${campaign.id}`, headers: { authorization: ADMIN } });
    expect(page.statusCode).toBe(200);
    expect(page.body).toContain(`/admin/campaigns/${campaign.id}/pause`);

    const paused = await s.app.inject({ method: 'POST', url: `/admin/campaigns/${campaign.id}/pause`, headers, payload: 'name=Asha&reason=Wrong+link' });
    expect(paused.statusCode).toBe(303);
    expect(s.store.requireCampaign(campaign.id)).toMatchObject({ status: 'paused', pausedReason: 'Wrong link' });
    expect(s.transport.sent.some((m) => m.subject.includes('paused'))).toBe(true);

    const resumed = await s.app.inject({ method: 'POST', url: `/admin/campaigns/${campaign.id}/resume`, headers, payload: 'name=Asha&note=Link+fixed' });
    expect(resumed.statusCode).toBe(303);
    expect(s.store.requireCampaign(campaign.id).status).not.toBe('paused');

    const cancelled = await s.app.inject({ method: 'POST', url: `/admin/campaigns/${campaign.id}/cancel`, headers, payload: 'name=Asha&note=Not+this+week' });
    expect(cancelled.statusCode).toBe(303);
    expect(s.store.requireCampaign(campaign.id).status).toBe('cancelled');

    const again = await s.app.inject({ method: 'POST', url: `/admin/campaigns/${campaign.id}/pause`, headers, payload: 'name=Asha&reason=again' });
    expect(again.statusCode).toBe(409);
    expect((await s.app.inject({ method: 'POST', url: `/admin/campaigns/${campaign.id}/delete`, headers, payload: 'name=Asha&note=x' })).statusCode).toBe(404);
    expect((await s.app.inject({ method: 'GET', url: '/admin/campaigns/999', headers: { authorization: ADMIN } })).statusCode).toBe(404);
  });

  it('guards every spelling of an admin path that reaches an admin route', async () => {
    const s = setUp();
    const campaign = s.store.createCampaign(newCampaign({ status: 'approved' }));
    for (const url of ['/%61dmin', '/adm%69n', `/%61dmin/campaigns/${campaign.id}`, '/admin?x=1']) {
      for (const method of ['GET', 'HEAD'] as const) {
        const res = await s.app.inject({ method, url });
        expect(res.statusCode, `${method} ${url}`).toBe(401);
      }
    }
    const noAuth = await s.app.inject({ method: 'POST', url: '/%61dmin/stop', headers: { ...FORM, origin: ORIGIN }, payload: 'name=Eve&reason=Stop+it' });
    expect(noAuth.statusCode).toBe(401);
    const crossSite = await s.app.inject({ method: 'POST', url: '/adm%69n/stop', headers: { authorization: ADMIN, ...FORM, origin: 'https://evil.example' }, payload: 'name=Eve&reason=Stop+it' });
    expect(crossSite.statusCode).toBe(403);
    const cancel = await s.app.inject({ method: 'POST', url: `/%61dmin/campaigns/${campaign.id}/cancel`, headers: FORM, payload: 'name=Eve&note=x' });
    expect(cancel.statusCode).toBe(401);
    expect(s.store.sendingStopped().stopped).toBe(false);
    expect(s.store.requireCampaign(campaign.id).status).toBe('approved');

    // A fragment or an absolute-form target cannot be sent through inject, so these go over a socket.
    for (const target of ['/admin#x', '/%61dmin#x', 'http://agent.example.com/admin', 'http://agent.example.com/%61dmin']) {
      expect(await rawStatus(s.app, `GET ${target} HTTP/1.1`), target).toBe(401);
    }
    const signedIn = await rawStatus(s.app, 'GET http://agent.example.com/admin HTTP/1.1', [`Authorization: ${ADMIN}`]);
    expect(signedIn).toBe(200);
  });

  it('answers 404 for every spelling of an admin path while the admin page is off', async () => {
    const off = setUp({ ADMIN_PASSWORD: '' });
    for (const url of ['/admin', '/%61dmin', '/adm%69n', '/admin/campaigns/1']) {
      const res = await off.app.inject({ method: 'GET', url, headers: { authorization: ADMIN } });
      expect(res.statusCode, url).toBe(404);
    }
    const stop = await off.app.inject({ method: 'POST', url: '/%61dmin/stop', headers: { authorization: ADMIN, ...FORM, origin: ORIGIN }, payload: 'name=Eve&reason=x' });
    expect(stop.statusCode).toBe(404);
    expect(off.store.sendingStopped().stopped).toBe(false);
    for (const target of ['/admin#x', 'http://agent.example.com/admin', 'http://agent.example.com/%61dmin']) {
      expect(await rawStatus(off.app, `GET ${target} HTTP/1.1`, [`Authorization: ${ADMIN}`]), target).toBe(404);
    }
  });

  it('sends the admin referrer policy only on admin routes', async () => {
    const s = setUp();
    const admin = await s.app.inject({ method: 'GET', url: '/%61dmin', headers: { authorization: ADMIN } });
    expect(admin.statusCode).toBe(200);
    expect(admin.headers['referrer-policy']).toBe('same-origin');
    const page = await s.app.inject({ method: 'GET', url: '/u/preview?next=/admin' });
    expect(page.headers['referrer-policy']).toBe('no-referrer');
  });
});

describe('SES webhook', () => {
  const TOPIC = 'arn:aws:sns:ap-south-1:123456789012:ses-events';
  const CERT_URL = 'https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-0123456789abcdef.pem';
  const keys = generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

  function signedNotification(message: unknown): Record<string, string> {
    const msg: Record<string, string> = {
      Type: 'Notification',
      MessageId: 'a1b2c3d4-0000-4000-8000-000000000001',
      TopicArn: TOPIC,
      Message: JSON.stringify(message),
      Timestamp: '2026-12-08T06:00:00.000Z',
    };
    const text = ['Message', 'MessageId', 'Timestamp', 'TopicArn', 'Type'].map((k) => `${k}\n${msg[k]}\n`).join('');
    return { ...msg, SignatureVersion: '2', Signature: sign('sha256', Buffer.from(text), keys.privateKey).toString('base64'), SigningCertURL: CERT_URL };
  }

  it('reads SNS posts sent as text/plain and records a hard bounce', async () => {
    const s = setUp({ SES_SNS_TOPIC_ARN: TOPIC }, { fetchCert: async () => keys.publicKey });
    const campaign = s.store.createCampaign(newCampaign({ status: 'sending' }));
    const contactId = s.readers[1] ?? 0;
    s.store.insertRecipients(campaign.id, [{ contactId, email: 'reader2@example.org', firstName: 'Asha', consentAt: null, wave: 1 }]);
    s.store.markSent(campaign.id, contactId, 'abc123@mail.example.com', '2026-12-08');
    const body = signedNotification({
      notificationType: 'Bounce',
      bounce: { bounceType: 'Permanent', bouncedRecipients: [{ emailAddress: 'reader2@example.org' }] },
      mail: { messageId: 'ses-1', destination: ['reader2@example.org'], commonHeaders: { messageId: '<abc123@mail.example.com>' } },
    });
    const res = await s.app.inject({ method: 'POST', url: '/webhooks/ses', headers: { 'content-type': 'text/plain; charset=UTF-8' }, payload: JSON.stringify(body) });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('recorded 1 bounce event');
    expect(s.store.isSuppressed('reader2@example.org')).toBe(true);
    expect(s.store.campaignStats(campaign.id).hardBounces).toBe(1);

    const forged = await s.app.inject({ method: 'POST', url: '/webhooks/ses', headers: { 'content-type': 'application/json' }, payload: JSON.stringify({ ...body, Message: '{}' }) });
    expect(forged.statusCode).toBe(403);
    expect((await s.app.inject({ method: 'POST', url: '/webhooks/ses', headers: { 'content-type': 'text/plain' }, payload: '' })).statusCode).toBe(400);
  });

  it('accepts SNS messages larger than the page body limit', async () => {
    const s = setUp({ SES_SNS_TOPIC_ARN: TOPIC }, { fetchCert: async () => keys.publicKey });
    const body = signedNotification({
      eventType: 'Delivery',
      delivery: { recipients: ['reader3@example.org'] },
      mail: { messageId: 'ses-2', headers: [{ name: 'X-Padding', value: 'x'.repeat(150 * 1024) }] },
    });
    const res = await s.app.inject({ method: 'POST', url: '/webhooks/ses', headers: { 'content-type': 'text/plain; charset=UTF-8' }, payload: JSON.stringify(body) });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('recorded 1 delivery event');
  });

  it('answers 404 while no topic is configured', async () => {
    const s = setUp();
    const res = await s.app.inject({ method: 'POST', url: '/webhooks/ses', headers: { 'content-type': 'text/plain' }, payload: '{"Type":"Notification"}' });
    expect(res.statusCode).toBe(404);
  });
});

describe('basics', () => {
  it('answers /health and shows a 404 page with the security headers', async () => {
    const s = setUp();
    const health = await s.app.inject({ method: 'GET', url: '/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toEqual({ ok: true });
    const missing = await s.app.inject({ method: 'GET', url: '/nothing-here' });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers['content-security-policy']).toBe(CSP);
    expect(missing.headers['x-frame-options']).toBe('DENY');
  });
});
