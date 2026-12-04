import { readFileSync } from 'node:fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseFeatures } from '../src/features.js';
import { createMcpServer, MCP_TOOLS } from '../src/mcp.js';
import type { RunDeps } from '../src/pipeline/run.js';
import { MemoryTransport } from '../src/send/transport.js';
import { extractPage } from '../src/site/extract.js';
import type { PageContent } from '../src/types.js';
import { memoryStore, testConfig } from './helpers/config.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

const MONDAY = new Date('2026-12-07T04:30:00.000Z');
const SITE = new URL('./fixtures/site/', import.meta.url);
const PAGES: Record<string, string> = {
  'https://www.example.com/fabrics': 'fabric-library.html',
  'https://www.example.com/tech-pack': 'tech-pack.html',
  'https://www.example.com/consultants': 'consultants.html',
};

async function readFixture(url: string): Promise<PageContent> {
  const file = PAGES[url];
  if (!file) throw new Error(`No fixture page for ${url}`);
  return extractPage(readFileSync(new URL(file, SITE), 'utf8'), url);
}

/** Version 2 lists the Connect to Claude tools first, then the version 1 drafting tools. */
const CONTRACT_TOOLS = [
  'get_overview',
  'list_updates',
  'list_inbox',
  'read_thread',
  'draft_reply',
  'send_reply',
  'list_emails',
  'get_email',
  'start_weekly_draft',
  'search_contacts',
  'add_contact',
  'mark_do_not_email',
  'list_features',
  'set_feature_live',
  'pause_sending',
  'stop_all_sending',
  'get_settings_summary',
  'get_feature',
  'list_images',
  'draft_email',
  'save_draft',
  'revise_draft',
  'get_draft',
  'request_approval',
  'get_last_results',
  'audience_summary',
];

interface Setup {
  client: Client;
  deps: RunDeps;
  transport: MemoryTransport;
}

const clients: Client[] = [];
afterEach(async () => {
  while (clients.length > 0) await clients.pop()?.close();
});

async function connect(): Promise<Setup> {
  const cfg = testConfig();
  const store = memoryStore();
  const transport = new MemoryTransport();
  const { features } = parseFeatures(readFileSync(cfg.site.featuresFile, 'utf8'), cfg);
  const deps: RunDeps = { store, cfg, llm: null, transport, now: () => MONDAY, readPage: readFixture, features };
  const server = createMcpServer(deps);
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  await client.connect(clientSide);
  clients.push(client);
  return { client, deps, transport };
}

type ToolResult = Awaited<ReturnType<Client['callTool']>>;

/** The one JSON text block every tool answers with. */
function payload(result: ToolResult): Record<string, unknown> {
  const content = 'content' in result ? result.content : undefined;
  if (!Array.isArray(content) || content.length !== 1) throw new Error('Expected exactly one content block');
  const block: unknown = content[0];
  if (typeof block !== 'object' || block === null || !('type' in block) || block.type !== 'text' || !('text' in block) || typeof block.text !== 'string') {
    throw new Error('Expected a text block');
  }
  const value: unknown = JSON.parse(block.text);
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('Expected a JSON object');
  return Object.fromEntries(Object.entries(value));
}

async function call(client: Client, name: string, args: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name, arguments: args });
  expect('isError' in result ? result.isError : undefined).not.toBe(true);
  return payload(result);
}

const DRAFT = {
  feature_id: 'fabric-library',
  segment: 'fashion',
  subject: 'Find fabrics by colour, weave and weight',
  preheader: 'Search the fabric library, keep shortlists and ask suppliers for swatches',
  paragraphs: [
    'The fabric library is a shared catalogue of fabrics listed by mills, traders and wholesalers on Example Platform. You can search it by colour, weave, weight, composition and width, and the filters can be combined, so a plain-weave cotton in a light weight is quick to find.',
    'Each fabric has its own page with photos, the composition, the weight in grams per square metre, the width, the minimum order quantity and the name of the supplier. You can save fabrics to a shortlist named after a collection, a film or a series, and share that shortlist with your team.',
    'From a fabric page, you can send a swatch request to the supplier and see the status of every request in one list. To try it, sign in to your Example Platform account and open Fabrics from the main menu.',
  ],
  link_text: 'Open the fabric library',
  image_id: 'fabric-grid',
  facts: [
    { id: 'f1', fact: 'A shared catalogue of fabrics from mills, traders and wholesalers.', quote: 'The fabric library is a shared catalogue of fabrics listed by mills, traders and wholesalers on Example Platform.' },
    { id: 'f2', fact: 'Search by colour, weave, weight, composition and width.', quote: 'You can search the library by colour, weave, weight, composition and width.' },
    { id: 'f3', fact: 'Filters can be combined.', quote: 'Filters can be combined, so you can look for a plain-weave cotton in a light weight' },
    {
      id: 'f4',
      fact: 'Each fabric page shows photos, composition, weight, width, minimum order and supplier.',
      quote: 'The page shows photos of the fabric, the composition, the weight in grams per square metre, the width, the minimum order quantity and the name of the supplier who listed it.',
    },
    { id: 'f5', fact: 'Shortlists can be named after a collection, a film or a series.', quote: 'A shortlist can be named after a collection, a film or a series' },
    { id: 'f6', fact: 'Shortlists can be shared with your team.', quote: 'Shortlists can be shared with your team.' },
    { id: 'f7', fact: 'Swatch requests go to the supplier from a fabric page.', quote: 'From a fabric page, you can send a swatch request to the supplier.' },
    { id: 'f8', fact: 'Every request has a status in one list.', quote: 'you can see the status of every request in one list' },
    { id: 'f9', fact: 'Sign in and open Fabrics from the main menu.', quote: 'To use the fabric library, sign in to your Example Platform account and open Fabrics from the main menu.' },
    { id: 'f10', fact: 'It lists ten million fabrics.', quote: 'The library lists ten million fabrics from every mill in India.' },
  ],
  claim_map: [
    { sentence: 'The fabric library is a shared catalogue of fabrics listed by mills, traders and wholesalers on Example Platform.', fact_ids: ['f1'] },
    {
      sentence: 'You can search it by colour, weave, weight, composition and width, and the filters can be combined, so a plain-weave cotton in a light weight is quick to find.',
      fact_ids: ['f2', 'f3'],
    },
    {
      sentence: 'Each fabric has its own page with photos, the composition, the weight in grams per square metre, the width, the minimum order quantity and the name of the supplier.',
      fact_ids: ['f4'],
    },
    { sentence: 'You can save fabrics to a shortlist named after a collection, a film or a series, and share that shortlist with your team.', fact_ids: ['f5', 'f6'] },
    { sentence: 'From a fabric page, you can send a swatch request to the supplier and see the status of every request in one list.', fact_ids: ['f7', 'f8'] },
    { sentence: 'To try it, sign in to your Example Platform account and open Fabrics from the main menu.', fact_ids: ['f9'] },
  ],
};

describe('MCP tools', () => {
  it('lists exactly the contract tools: none approves, resumes sending or changes settings', async () => {
    const { client } = await connect();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    expect(names).toEqual(CONTRACT_TOOLS);
    expect([...MCP_TOOLS]).toEqual(CONTRACT_TOOLS);
    for (const name of names) {
      expect(name).not.toMatch(/^approve|resume|settings_(?!summary)|erase|unsuppress/);
    }
    for (const tool of tools) expect(tool.description?.length ?? 0).toBeGreaterThan(20);
    // Sending is only ever a confirmed reply inside an existing conversation.
    const send = tools.find((t) => t.name === 'send_reply');
    expect(send?.inputSchema.required).toEqual(expect.arrayContaining(['thread_id', 'text', 'confirm']));
  });

  it('lists features with the next pick and the image rights', async () => {
    const { client } = await connect();
    const features = await call(client, 'list_features');
    expect(features.next_pick).toMatchObject({ feature_id: 'fabric-library', segment: 'fashion' });
    expect(Array.isArray(features.features) && features.features.length).toBe(5);

    const images = await call(client, 'list_images', { feature_id: 'fabric-library' });
    expect(images.images).toEqual([
      expect.objectContaining({ id: 'fabric-grid', cleared_for_email: true }),
      expect.objectContaining({ id: 'fabric-mockup', ai_made: true, cleared_for_email: false }),
    ]);
  });

  it('reads a feature, saves a client draft, revises it and asks for approval', async () => {
    const { client, deps, transport } = await connect();
    const brief = await call(client, 'get_feature', { feature_id: 'fabric-library' });
    expect(brief.feature).toMatchObject({ id: 'fabric-library', url: 'https://www.example.com/fabrics' });
    expect(Array.isArray(brief.facts) && brief.facts.length).toBeGreaterThanOrEqual(2);
    expect(brief.images).toEqual([expect.objectContaining({ id: 'fabric-grid' })]);
    expect(brief.rules).toMatchObject({ paragraphs: 3 });

    const saved = await call(client, 'save_draft', DRAFT);
    expect(saved).toMatchObject({ status: 'draft', writer: 'mcp-client', qa: expect.objectContaining({ verdict: 'pass' }) });
    expect(saved.link_url).toBe('https://www.example.com/fabrics');
    expect(saved.plain_text_preview).toEqual(expect.stringContaining('Hi Priya,'));
    // The invented quote was dropped, with a note for the approver.
    expect(Array.isArray(saved.facts) && saved.facts.length).toBe(9);
    expect(saved.qa).toMatchObject({ checks: [expect.objectContaining({ code: 'facts_note', message: expect.stringContaining('"f10" was dropped') })] });
    const id = saved.id;
    if (typeof id !== 'number') throw new Error('no campaign id');
    expect(deps.store.auditLog({ campaignId: id })[0]).toMatchObject({ actor: 'mcp-client (test-client)', action: 'campaign.client_draft' });

    const revised = await call(client, 'revise_draft', { campaign_id: id, subject: 'Search the fabric library by colour and weave' });
    expect(revised).toMatchObject({ id, status: 'draft', subject: 'Search the fabric library by colour and weave' });
    expect((await call(client, 'get_draft', { campaign_id: id })).subject).toBe('Search the fabric library by colour and weave');

    const asked = await call(client, 'request_approval', { campaign_id: id });
    expect(asked).toMatchObject({ campaign_id: id, status: 'pending_approval', approvers_emailed: 1 });
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]?.to).toBe('approver@example.com');
    expect(JSON.stringify(asked)).not.toContain('approver@example.com');
    expect(deps.store.requireCampaign(id).approvedAt).toBeNull();
  });

  it('runs the fixed pipeline with draft_email without asking for approval', async () => {
    const { client, transport } = await connect();
    const result = await call(client, 'draft_email', { feature_id: 'tech-pack' });
    expect(result.outcome).toBe('draft');
    expect(result.draft).toMatchObject({ status: 'draft', feature_id: 'tech-pack', segment: 'fashion', writer: 'offline-template' });
    expect(transport.sent).toHaveLength(0);
  });

  it('gives audience and result totals only, never names or addresses', async () => {
    const { client, deps } = await connect();
    const { store } = deps;
    const ids: number[] = [];
    for (const [email, segment] of [
      ['meera.nair@example.org', 'fashion'],
      ['kabir.rao@example.org', 'film_ott'],
      ['sana.iqbal@example.org', 'fashion'],
    ] as const) {
      const { id } = store.upsertContact({ email, segment, name: 'Meera Nair' });
      store.setConsent(id, { status: 'granted', method: 'form', consentedAt: '2026-11-01T04:30:00Z', proof: 'form' });
      ids.push(id);
    }
    store.suppress({ email: 'sana.iqbal@example.org' }, 'unsubscribed', null, 'page');

    const audience = await call(client, 'audience_summary');
    expect(audience.segments).toEqual(
      expect.arrayContaining([expect.objectContaining({ segment: 'fashion', total: 2, sendable: 1, suppressed: 1 }), expect.objectContaining({ segment: 'film_ott', total: 1, sendable: 1 })]),
    );
    expect(audience.do_not_email).toMatchObject({ unsubscribed: 1 });
    expect(audience.sending_stopped).toBe(false);

    const campaign = store.createCampaign({
      runId: null,
      featureId: 'fabric-library',
      segment: 'fashion',
      status: 'sending',
      subject: 'Find any fabric in seconds',
      preheader: 'Search by colour',
      paragraphs: ['One.', 'Two.', 'Three.'],
      linkText: 'Open the fabric library',
      linkUrl: 'https://www.example.com/fabrics',
      image: null,
      facts: [],
      claimMap: [],
      qa: { verdict: 'pass', checks: [], ai: null, checkedAt: '2026-12-07T04:00:00.000Z' },
      writer: 'offline-template',
    });
    store.insertRecipients(campaign.id, [{ contactId: ids[0] ?? 0, email: 'meera.nair@example.org', firstName: 'Meera', consentAt: null, wave: 1 }]);
    store.markSent(campaign.id, ids[0] ?? 0, 'm1@mail.example.com', '2026-12-08');
    const results = await call(client, 'get_last_results', { limit: 3 });
    expect(results.campaigns).toEqual([expect.objectContaining({ id: campaign.id, stats: expect.objectContaining({ sent: 1, total: 1 }) })]);

    for (const text of [JSON.stringify(audience), JSON.stringify(results)]) {
      expect(text).not.toMatch(/@example\.org|Meera|Kabir|Sana/);
    }
  });

  it('answers a failure with one JSON error block', async () => {
    const { client } = await connect();
    const result = await client.callTool({ name: 'get_draft', arguments: { campaign_id: 999 } });
    expect('isError' in result && result.isError).toBe(true);
    expect(payload(result).error).toContain('Campaign 999 not found');

    const unknown = await client.callTool({ name: 'get_feature', arguments: { feature_id: 'nope' } });
    expect('isError' in unknown && unknown.isError).toBe(true);
    expect(payload(unknown).error).toContain('no feature "nope"');
  });
});
