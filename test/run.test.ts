import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { verifyApprovalToken } from '../src/approval.js';
import { parseFeatures } from '../src/features.js';
import { AUTH_HELP } from '../src/llm/anthropic.js';
import { LlmError, type LlmClient, type LlmJsonRequest, type LlmJsonResponse, type LlmStep } from '../src/llm/client.js';
import {
  cancelCampaign,
  draftCampaign,
  getFeatureBrief,
  MAX_REWRITES,
  reviseDraft,
  saveClientDraft,
  type ClientDraftInput,
  type RunDeps,
} from '../src/pipeline/run.js';
import { runSafely, startScheduler } from '../src/scheduler.js';
import { MemoryTransport } from '../src/send/transport.js';
import { extractPage } from '../src/site/extract.js';
import type { PageContent } from '../src/types.js';
import { memoryStore, testConfig } from './helpers/config.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

// Monday 7 Dec 2026, 10:00 IST: the weekly draft time.
const MONDAY = new Date('2026-12-07T04:30:00.000Z');
const SITE = new URL('./fixtures/site/', import.meta.url);
const PAGES: Record<string, string> = {
  'https://www.example.com/fabrics': 'fabric-library.html',
  'https://www.example.com/tech-pack': 'tech-pack.html',
  'https://www.example.com/consultants': 'consultants.html',
};

/** Reads the fixture page for a feature URL (no network). `html` replaces every page. */
function fixtureReader(html?: string): (url: string) => Promise<PageContent> {
  return async (url) => {
    const file = PAGES[url];
    if (!file && html === undefined) throw new Error(`No fixture page for ${url}`);
    return extractPage(html ?? readFileSync(new URL(file ?? '', SITE), 'utf8'), url);
  };
}

interface Setup {
  deps: RunDeps;
  store: RunDeps['store'];
  transport: MemoryTransport;
  runRow: (id: number) => { status: string; note: string | null } | undefined;
}

function setUp(extra: Partial<RunDeps> = {}): Setup {
  const cfg = testConfig();
  const store = memoryStore();
  const transport = new MemoryTransport();
  const { features } = parseFeatures(readFileSync(cfg.site.featuresFile, 'utf8'), cfg);
  const deps: RunDeps = { store, cfg, llm: null, transport, now: () => MONDAY, readPage: fixtureReader(), features, ...extra };
  return {
    deps,
    store,
    transport,
    runRow: (id) => store.db.prepare('SELECT status, note FROM runs WHERE id = ?').get(id) as { status: string; note: string | null } | undefined,
  };
}

/** An AI client that answers each step from a script and records every request. */
class ScriptedLlm implements LlmClient {
  readonly name = 'scripted';
  readonly calls: Array<{ step: LlmStep; user: string }> = [];

  constructor(private readonly replies: Partial<Record<LlmStep, () => unknown>>) {}

  async json<T>(req: LlmJsonRequest<T>): Promise<LlmJsonResponse<T>> {
    this.calls.push({ step: req.step, user: req.user });
    const reply = this.replies[req.step];
    if (!reply) throw new Error(`No scripted reply for ${req.step}`);
    return {
      data: req.schema.parse(reply()),
      usage: { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
      model: req.model,
    };
  }
}

const FACTS = [
  {
    id: 'f1',
    fact: 'The fabric library is a shared catalogue of fabrics from mills, traders and wholesalers.',
    quote: 'The fabric library is a shared catalogue of fabrics listed by mills, traders and wholesalers on Example Platform.',
  },
  { id: 'f2', fact: 'You can search by colour, weave, weight, composition and width.', quote: 'You can search the library by colour, weave, weight, composition and width.' },
  { id: 'f3', fact: 'Filters can be combined.', quote: 'Filters can be combined, so you can look for a plain-weave cotton in a light weight' },
  {
    id: 'f4',
    fact: 'Each fabric page shows photos, the composition, the weight, the width, the minimum order quantity and the supplier.',
    quote:
      'The page shows photos of the fabric, the composition, the weight in grams per square metre, the width, the minimum order quantity and the name of the supplier who listed it.',
  },
  { id: 'f5', fact: 'A shortlist can be named after a collection, a film or a series.', quote: 'A shortlist can be named after a collection, a film or a series' },
  { id: 'f6', fact: 'Shortlists can be shared with your team.', quote: 'Shortlists can be shared with your team.' },
  { id: 'f7', fact: 'From a fabric page you can send a swatch request to the supplier.', quote: 'From a fabric page, you can send a swatch request to the supplier.' },
  { id: 'f8', fact: 'You can see the status of every swatch request in one list.', quote: 'you can see the status of every request in one list' },
  {
    id: 'f9',
    fact: 'To use it, sign in and open Fabrics from the main menu.',
    quote: 'To use the fabric library, sign in to your Example Platform account and open Fabrics from the main menu.',
  },
];

const PARAGRAPHS = [
  'The fabric library is a shared catalogue of fabrics listed by mills, traders and wholesalers on Example Platform. You can search it by colour, weave, weight, composition and width, and the filters can be combined, so a plain-weave cotton in a light weight is quick to find.',
  'Each fabric has its own page with photos, the composition, the weight in grams per square metre, the width, the minimum order quantity and the name of the supplier. You can save fabrics to a shortlist named after a collection, a film or a series, and share that shortlist with your team.',
  'From a fabric page, you can send a swatch request to the supplier and see the status of every request in one list. To try it, sign in to your Example Platform account and open Fabrics from the main menu.',
];

const CLAIMS = [
  { sentence: 'The fabric library is a shared catalogue of fabrics listed by mills, traders and wholesalers on Example Platform.', factIds: ['f1'] },
  {
    sentence: 'You can search it by colour, weave, weight, composition and width, and the filters can be combined, so a plain-weave cotton in a light weight is quick to find.',
    factIds: ['f2', 'f3'],
  },
  {
    sentence:
      'Each fabric has its own page with photos, the composition, the weight in grams per square metre, the width, the minimum order quantity and the name of the supplier.',
    factIds: ['f4'],
  },
  { sentence: 'You can save fabrics to a shortlist named after a collection, a film or a series, and share that shortlist with your team.', factIds: ['f5', 'f6'] },
  { sentence: 'From a fabric page, you can send a swatch request to the supplier and see the status of every request in one list.', factIds: ['f7', 'f8'] },
  { sentence: 'To try it, sign in to your Example Platform account and open Fabrics from the main menu.', factIds: ['f9'] },
];

function clientDraft(overrides: Partial<ClientDraftInput> = {}): ClientDraftInput {
  return {
    featureId: 'fabric-library',
    segment: 'fashion',
    subject: 'Find fabrics by colour, weave and weight',
    preheader: 'Search the fabric library, keep shortlists and ask suppliers for swatches',
    paragraphs: PARAGRAPHS,
    linkText: 'Open the fabric library',
    imageId: 'fabric-grid',
    claimMap: CLAIMS,
    facts: FACTS,
    actor: 'mcp-client (test)',
    ...overrides,
  };
}

/** Records that `featureId` went to `segment` at `at`, as a finished campaign with one email sent. */
function alreadySent(store: RunDeps['store'], featureId: string, segment: string, at: Date): void {
  const campaign = store.createCampaign({
    runId: null,
    featureId,
    segment,
    status: 'sending',
    subject: 'An earlier email',
    preheader: 'Sent before',
    paragraphs: ['One.', 'Two.', 'Three.'],
    linkText: 'Open it',
    linkUrl: 'https://www.example.com/fabrics',
    image: null,
    facts: [],
    claimMap: [],
    qa: { verdict: 'pass', checks: [], ai: null, checkedAt: at.toISOString() },
    writer: 'offline-template',
  });
  store.insertRecipients(campaign.id, [{ contactId: 999, email: 'earlier@example.org', firstName: null, consentAt: null, wave: 1 }]);
  store.markSent(campaign.id, 999, `earlier-${campaign.id}@mail.example.com`, '2026-11-24');
  store.db.prepare('UPDATE recipients SET sent_at = ? WHERE campaign_id = ?').run(at.toISOString(), campaign.id);
  store.transition(campaign.id, ['sending'], 'sent', { sentAt: at.toISOString() });
}

const TWO_WEEKS_BEFORE = new Date(MONDAY.getTime() - 14 * 86_400_000);

describe('draftCampaign', () => {
  it('drafts offline, passes QA and asks the approvers on a weekly run', async () => {
    const { deps, store, transport, runRow } = setUp();
    const result = await draftCampaign(deps, { kind: 'weekly', actor: 'scheduler', requestApproval: true });

    expect(result.outcome).toBe('pending_approval');
    const campaign = result.campaign;
    if (!campaign) throw new Error('no campaign');
    expect(campaign).toMatchObject({ status: 'pending_approval', featureId: 'fabric-library', segment: 'fashion', writer: 'offline-template' });
    expect(campaign.qa.verdict).toBe('pass');
    expect(campaign.facts.length).toBeGreaterThanOrEqual(2);
    expect(campaign.linkUrl).toBe('https://www.example.com/fabrics');
    expect(campaign.image?.id).toBe('fabric-grid');
    expect(campaign.qa.checks.some((c) => c.code === 'writer_note' && c.level === 'warn')).toBe(true);
    expect(runRow(result.runId)?.status).toBe('ok');
    expect(campaign.runId).toBe(result.runId);

    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]?.to).toBe('approver@example.com');
    expect(transport.sent[0]?.subject).toBe(`[Approve?] ${campaign.subject}`);
    expect(transport.sent[0]?.text).toContain('https://agent.example.com/approve/');

    const actions = store.auditLog({ campaignId: campaign.id }).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['campaign.draft', 'campaign.request_approval', 'run.draft']));
  });

  it('skips a weekly run while a campaign is open, but a person may still draft', async () => {
    const { deps, store, transport, runRow } = setUp();
    const first = await draftCampaign(deps, { kind: 'weekly', actor: 'scheduler', requestApproval: true });
    expect(first.outcome).toBe('pending_approval');

    const second = await draftCampaign(deps, { kind: 'weekly', actor: 'scheduler', requestApproval: true });
    expect(second.outcome).toBe('skipped');
    expect(second.campaign).toBeNull();
    expect(second.message).toContain(`#${first.campaign?.id}`);
    expect(runRow(second.runId)?.status).toBe('skipped');
    expect(store.listCampaigns()).toHaveLength(1);
    expect(transport.sent).toHaveLength(1); // no team alert for a skip

    const manual = await draftCampaign(deps, { kind: 'manual', actor: 'cli (test)', featureId: 'tech-pack', requestApproval: false });
    expect(manual.outcome).toBe('draft');
    expect(manual.campaign).toMatchObject({ status: 'draft', featureId: 'tech-pack', segment: 'fashion' });
  });

  it('blocks the run and tells the team when the page gives fewer than 2 facts', async () => {
    const thin = '<!doctype html><title>Fabric library</title><main><h1>Fabric library</h1><p>The fabric library opens to every designer next month.</p></main>';
    const { deps, store, transport, runRow } = setUp({ readPage: fixtureReader(thin) });
    const result = await draftCampaign(deps, { kind: 'weekly', actor: 'scheduler', requestApproval: true });

    expect(result.outcome).toBe('blocked');
    expect(result.campaign).toBeNull();
    expect(result.message).toMatch(/at least 2 are needed/);
    expect(runRow(result.runId)?.status).toBe('blocked');
    expect(store.listCampaigns()).toHaveLength(0);
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]?.to).toBe('approver@example.com');
    expect(transport.sent[0]?.subject).toContain('Weekly draft blocked');
    expect(transport.sent[0]?.html).toBe('');
  });

  it('fails clearly for an unknown feature or segment, without alerting on a manual run', async () => {
    const { deps, transport } = setUp();
    const unknown = await draftCampaign(deps, { kind: 'manual', actor: 'cli (test)', featureId: 'nope', requestApproval: true });
    expect(unknown).toMatchObject({ outcome: 'failed', campaign: null });
    expect(unknown.message).toContain('no feature "nope"');
    const beta = await draftCampaign(deps, { kind: 'manual', actor: 'cli (test)', featureId: 'costume-rental', requestApproval: true });
    expect(beta.message).toContain('only live features');
    const segment = await draftCampaign(deps, { kind: 'manual', actor: 'cli (test)', segment: 'nobody', requestApproval: true });
    expect(segment.message).toContain('"nobody" is not a segment');
    const wrongAudience = await draftCampaign(deps, { kind: 'manual', actor: 'cli (test)', featureId: 'tech-pack', segment: 'film_ott', requestApproval: true });
    expect(wrongAudience.outcome).toBe('failed');
    expect(transport.sent).toHaveLength(0);
  });

  it('keeps an MCP client to the 8-week repeat gap, while a person may repeat a feature with a warning', async () => {
    const { deps, store } = setUp();
    alreadySent(store, 'fabric-library', 'fashion', TWO_WEEKS_BEFORE);

    const mcp = await draftCampaign(deps, { kind: 'mcp', actor: 'mcp-client (test)', featureId: 'fabric-library', segment: 'fashion', requestApproval: false });
    expect(mcp).toMatchObject({ outcome: 'blocked', campaign: null });
    expect(mcp.message).toContain('"Fabric library" went to Fashion designers and labels within the last 8 weeks');
    // The same feature may still go to a group that has not had it.
    const otherGroup = await draftCampaign(deps, { kind: 'mcp', actor: 'mcp-client (test)', featureId: 'fabric-library', requestApproval: false });
    expect(otherGroup.campaign).toMatchObject({ featureId: 'fabric-library', segment: 'film_ott' });

    await expect(saveClientDraft(deps, clientDraft())).rejects.toThrow('no feature goes to the same group again within 8 weeks');

    const person = await draftCampaign(deps, { kind: 'manual', actor: 'cli (test)', featureId: 'fabric-library', segment: 'fashion', requestApproval: false });
    expect(person.outcome).toBe('draft');
    expect(person.campaign?.qa.checks).toContainEqual(
      expect.objectContaining({ level: 'warn', code: 'repeat_note', message: expect.stringContaining('within the 8-week repeat gap; a person chose to send it again') }),
    );
    // An edit keeps the warning for the approver.
    const edited = await reviseDraft(deps, person.campaign?.id ?? 0, { subject: 'Find fabrics by colour and weave' }, 'cli (test)');
    expect(edited.qa.checks.map((c) => c.code)).toContain('repeat_note');
  });

  it('emails only features with an approved image', async () => {
    const cfg = testConfig();
    const { features } = parseFeatures(readFileSync(cfg.site.featuresFile, 'utf8'), cfg);
    // The fabric library keeps only its AI-made image.
    const noImage = features.map((f) => (f.id === 'fabric-library' ? { ...f, images: f.images.filter((i) => i.aiMade) } : f));
    const { deps } = setUp({ features: noImage });

    const weekly = await draftCampaign(deps, { kind: 'weekly', actor: 'scheduler', requestApproval: false });
    expect(weekly.campaign?.featureId).not.toBe('fabric-library'); // it would win on priority otherwise
    const manual = await draftCampaign(deps, { kind: 'manual', actor: 'cli (test)', featureId: 'fabric-library', requestApproval: false });
    expect(manual).toMatchObject({ outcome: 'failed', campaign: null });
    expect(manual.message).toContain('"Fabric library" has no approved image');
    await expect(saveClientDraft(deps, clientDraft({ imageId: null }))).rejects.toThrow('has no approved image');
  });

  it(`sends a "fix" draft back to the writer at most ${MAX_REWRITES} times, then saves it blocked`, async () => {
    const llm = new ScriptedLlm({
      facts: () => ({ status: 'ok', problem: null, facts: FACTS.slice(0, 4), flags: [], instructions_found: [] }),
      // Far too short every time: the word-count check asks for a fix.
      write: () => ({
        subject: 'Find fabrics by colour and weave',
        preheader: 'Search the fabric library by colour, weave, weight and width',
        paragraphs: [
          'The fabric library is a shared catalogue of fabrics listed by mills, traders and wholesalers on Example Platform.',
          'You can search the library by colour, weave, weight, composition and width.',
          'Filters can be combined.',
        ],
        link_text: 'Open the fabric library',
        claim_map: [
          { sentence: 'The fabric library is a shared catalogue of fabrics listed by mills, traders and wholesalers on Example Platform.', fact_ids: ['f1'] },
          { sentence: 'You can search the library by colour, weave, weight, composition and width.', fact_ids: ['f2'] },
          { sentence: 'Filters can be combined.', fact_ids: ['f3'] },
        ],
        image_id: 'fabric-grid',
        image_alt: null,
        notes: [],
      }),
      qa: () => ({ verdict: 'pass', issues: [] }),
    });
    const { deps, store, transport } = setUp({ llm });
    const result = await draftCampaign(deps, { kind: 'weekly', actor: 'scheduler', requestApproval: true });

    const steps = llm.calls.map((c) => c.step);
    expect(steps.filter((s) => s === 'facts')).toHaveLength(1);
    expect(steps.filter((s) => s === 'write')).toHaveLength(1 + MAX_REWRITES);
    expect(steps.filter((s) => s === 'qa')).toHaveLength(1 + MAX_REWRITES);
    const rewrite = JSON.parse(llm.calls.filter((c) => c.step === 'write')[1]?.user ?? '{}') as { qa_notes?: string[] };
    expect(rewrite.qa_notes?.some((n) => n.includes('word_count'))).toBe(true);

    expect(result.outcome).toBe('blocked');
    expect(result.campaign).toMatchObject({ status: 'blocked', writer: 'claude-opus-5-5' });
    expect(result.campaign?.qa.verdict).toBe('fix');
    const draftAudit = store.auditLog({ campaignId: result.campaign?.id ?? 0 }).find((a) => a.action === 'campaign.draft');
    expect(draftAudit?.detail).toMatchObject({ rewrites: MAX_REWRITES, verdict: 'fix' });
    // Every AI call is recorded against the run, and the team hears about the block.
    const calls = store.db.prepare('SELECT COUNT(*) AS n FROM llm_calls WHERE run_id = ?').get(result.runId) as { n: number };
    expect(calls.n).toBe(llm.calls.length);
    expect(transport.sent.map((m) => m.subject)).toEqual([expect.stringContaining('Weekly draft blocked')]);
    expect(transport.sent[0]?.text).toContain(`outreach edit ${result.campaign?.id}`);
  });

  it('turns missing Anthropic credentials into the clear message', async () => {
    const llm = new ScriptedLlm({
      facts: () => {
        throw new LlmError('auth', 'Could not resolve authentication method');
      },
    });
    const { deps, transport, runRow } = setUp({ llm });
    const result = await draftCampaign(deps, { kind: 'weekly', actor: 'scheduler', requestApproval: true });
    expect(result).toMatchObject({ outcome: 'failed', campaign: null, message: AUTH_HELP });
    expect(runRow(result.runId)?.status).toBe('failed');
    expect(transport.sent[0]?.subject).toContain('Weekly draft failed');
    expect(transport.sent[0]?.text).toContain(AUTH_HELP);
  });
});

describe('client drafts and edits', () => {
  it('gives an MCP client the page, facts copied from it and the cleared images', async () => {
    const { deps } = setUp();
    const brief = await getFeatureBrief(deps, 'fabric-library');
    expect(brief.page.title).toContain('Fabric library');
    expect(brief.page.excerpt).toContain('shared catalogue of fabrics');
    expect(brief.facts.length).toBeGreaterThanOrEqual(2);
    for (const fact of brief.facts) expect(brief.page.excerpt).toContain(fact.quote);
    expect(brief.images.map((i) => i.id)).toEqual(['fabric-grid']);
    await expect(getFeatureBrief(deps, 'nope')).rejects.toThrow('no feature "nope"');
  });

  it('re-reads the page, drops invented quotes and saves a passing draft', async () => {
    const { deps, store } = setUp();
    const invented = { id: 'f10', fact: 'It lists ten million fabrics.', quote: 'The library lists ten million fabrics from every mill in India.' };
    const campaign = await saveClientDraft(deps, clientDraft({ facts: [...FACTS, invented] }));

    expect(campaign.facts.map((f) => f.id)).toEqual(FACTS.map((f) => f.id));
    expect(campaign.qa.checks).toContainEqual(expect.objectContaining({ level: 'warn', code: 'facts_note', message: expect.stringContaining('"f10" was dropped') }));
    expect(campaign).toMatchObject({ status: 'draft', writer: 'mcp-client', linkUrl: 'https://www.example.com/fabrics' });
    expect(campaign.qa.verdict).toBe('pass');
    const audit = store.auditLog({ campaignId: campaign.id }).find((a) => a.action === 'campaign.client_draft');
    expect(audit).toMatchObject({ actor: 'mcp-client (test)', detail: expect.objectContaining({ factsGiven: 10, factsKept: 9 }) });
  });

  it('blocks a client draft whose claims rest on a dropped fact, and refuses images that are not cleared', async () => {
    const { deps } = setUp();
    const invented = { id: 'f10', fact: 'It lists ten million fabrics.', quote: 'The library lists ten million fabrics from every mill in India.' };
    const leaning = await saveClientDraft(
      deps,
      clientDraft({ facts: [...FACTS, invented], claimMap: [...CLAIMS, { sentence: 'To try it, sign in to your Example Platform account and open Fabrics from the main menu.', factIds: ['f10'] }] }),
    );
    expect(leaning.status).toBe('blocked');
    expect(leaning.qa.checks).toContainEqual(expect.objectContaining({ level: 'block', code: 'claim_dropped_fact', message: expect.stringContaining('f10') }));

    await expect(saveClientDraft(deps, clientDraft({ imageId: 'fabric-mockup' }))).rejects.toThrow('not cleared for email');
    await expect(saveClientDraft(deps, clientDraft({ segment: 'film_ott', featureId: 'tech-pack' }))).rejects.toThrow('not for');
  });

  it('without an AI review, blocks a client draft with a sentence that no verified fact backs', async () => {
    const { deps } = setUp();
    const invented = 'It also prints a care label for every fabric you order.';
    const paragraphs = [PARAGRAPHS[0] ?? '', PARAGRAPHS[1] ?? '', `${PARAGRAPHS[2] ?? ''} ${invented}`];
    const campaign = await saveClientDraft(deps, clientDraft({ paragraphs }));
    expect(campaign.status).toBe('blocked');
    expect(campaign.qa.ai).toBeNull();
    expect(campaign.qa.checks).toContainEqual(
      expect.objectContaining({ level: 'fix', code: 'claim_uncovered', message: expect.stringContaining('It also prints a care label') }),
    );

    // A map sentence that is not in the paragraphs is a problem too, not just a warning.
    const stray = await saveClientDraft(deps, clientDraft({ claimMap: [...CLAIMS, { sentence: 'It lists every mill in India.', factIds: ['f1'] }] }));
    expect(stray.status).toBe('blocked');
    expect(stray.qa.checks).toContainEqual(expect.objectContaining({ level: 'fix', code: 'claim_not_found' }));

    // An MCP client may not slip a sentence in through an edit either.
    const fine = await saveClientDraft(deps, clientDraft());
    expect(fine.status).toBe('draft');
    const edited = await reviseDraft(deps, fine.id, { paragraphs }, 'mcp-client (test)');
    expect(edited.status).toBe('blocked');
    expect(edited.qa.checks.map((c) => c.code)).toContain('claim_uncovered');
  });

  it("re-checks a person's edit and voids the approval links of a pending campaign", async () => {
    const { deps, store } = setUp();
    const drafted = await draftCampaign(deps, { kind: 'manual', actor: 'cli (test)', requestApproval: true });
    const pending = drafted.campaign;
    if (!pending) throw new Error('no campaign');
    expect(pending.status).toBe('pending_approval');
    const sent = deps.transport instanceof MemoryTransport ? deps.transport.sent : [];
    const token = /\/approve\/([\w.-]+)/.exec(sent[0]?.text ?? '')?.[1] ?? '';
    expect(verifyApprovalToken(deps, token, MONDAY).ok).toBe(true);

    const edited = await reviseDraft(deps, pending.id, { subject: 'A closer look at the Fabric library' }, 'cli (asha)');
    expect(edited).toMatchObject({ status: 'draft', writer: 'person', subject: 'A closer look at the Fabric library' });
    expect(edited.contentHash).not.toBe(pending.contentHash);
    expect(verifyApprovalToken(deps, token, MONDAY)).toEqual({ ok: false, reason: 'changed' });
    const audit = store.auditLog({ campaignId: pending.id }).find((a) => a.action === 'campaign.edit');
    expect(audit).toMatchObject({ actor: 'cli (asha)', detail: expect.objectContaining({ fields: ['subject'], previousStatus: 'pending_approval' }) });

    const blocked = await reviseDraft(deps, pending.id, { paragraphs: ['Too short.'] }, 'mcp-client (test)');
    expect(blocked).toMatchObject({ status: 'blocked', writer: 'mcp-client' });
    await expect(reviseDraft(deps, pending.id, {}, 'cli (asha)')).rejects.toThrow('Nothing to change');
  });

  it('cancels only with a note, and never a finished campaign', async () => {
    const { deps, store } = setUp();
    const drafted = await draftCampaign(deps, { kind: 'manual', actor: 'cli (test)', requestApproval: false });
    const id = drafted.campaign?.id ?? 0;
    expect(() => cancelCampaign(deps, id, 'cli (asha)', '  ')).toThrow('note is required');
    cancelCampaign(deps, id, 'cli (asha)', 'Wrong week for this feature');
    expect(store.requireCampaign(id)).toMatchObject({ status: 'cancelled', decisionNote: 'Wrong week for this feature' });
    expect(() => cancelCampaign(deps, id, 'cli (asha)', 'again')).toThrow('only a campaign that has not finished');
  });
});

describe('startScheduler', () => {
  /** Weekday, hour and minute of `date` on the wall clock in Asia/Kolkata (the test TIMEZONE). */
  const inIndia = (date: Date | null | undefined): string =>
    date ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date) : 'none';

  it('runs the draft, report, send and expiry jobs on their patterns, read in TIMEZONE', () => {
    const { deps } = setUp();
    const scheduler = startScheduler({ store: deps.store, cfg: deps.cfg, transport: deps.transport, llm: null });
    try {
      const jobs = scheduler.jobs();
      expect(jobs.map((j) => [j.name, j.pattern, j.stopped])).toEqual([
        ['draft', '0 10 * * 1', false],
        ['report', '0 9 * * 1', false],
        ['send', '* * * * *', false],
        ['expiry', '*/15 * * * *', false],
      ]);
      expect(inIndia(jobs[0]?.nextRun)).toBe('Mon 10:00');
      expect(inIndia(jobs[1]?.nextRun)).toBe('Mon 09:00');
      const nextSend = jobs[2]?.nextRun?.getTime() ?? 0;
      expect(nextSend - Date.now()).toBeLessThanOrEqual(60_000);
      expect(new Date(jobs[3]?.nextRun ?? 0).getUTCMinutes() % 15).toBe(0);
    } finally {
      scheduler.stop();
    }
    expect(scheduler.jobs().every((j) => j.stopped && j.nextRun === null)).toBe(true);
  });

  it('logs a failing job and keeps going', async () => {
    await expect(runSafely('draft', async () => { throw new Error('the page could not be read'); })).resolves.toBeUndefined();
    let ran = false;
    await runSafely('send', async () => { ran = true; });
    expect(ran).toBe(true);
  });
});
