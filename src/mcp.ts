/**
 * The MCP door (stdio), for an AI client such as Claude Desktop or Claude Code. The client can
 * read our features and pages, prepare or revise drafts, and ask a person to approve one. It
 * cannot read contacts, approve, send, or change the "do not email" list: those stay with people.
 * Every tool answers with one short JSON text block. Logs go to stderr only (stdout is the channel).
 */
import { realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { requestApproval } from './approval.js';
import { ConfigError, loadConfig, loadEnvFile } from './config.js';
import { Store } from './db/store.js';
import { previewLinks, renderEmail, sampleRecipient } from './email/render.js';
import { eligibleImages, loadFeatures, pickNext } from './features.js';
import { createLlmClient } from './llm/client.js';
import { SUBJECT_MAX } from './pipeline/qa.js';
import { describeFailure, draftCampaign, getFeatureBrief, reviseDraft, saveClientDraft, type DraftEdits, type RunDeps } from './pipeline/run.js';
import { createTransport } from './send/transport.js';
import type { Campaign, CampaignStats, Feature } from './types.js';
import { log } from './util/log.js';

const VERSION = '0.1.0';

/** The tools, in the order clients list them. Nothing here reads contacts, approves or sends. */
export const MCP_TOOLS = [
  'list_features',
  'get_feature',
  'list_images',
  'draft_email',
  'save_draft',
  'revise_draft',
  'get_draft',
  'request_approval',
  'get_last_results',
  'audience_summary',
] as const;

const featureId = z.string().min(1).max(64).describe('Feature id from list_features, e.g. "fabric-library"');
const campaignId = z.number().int().positive().describe('Campaign (draft) id');
const segmentId = z.string().min(1).max(32).describe('Segment id from list_features, e.g. "fashion"');
const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false } as const;
const WRITES = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;

/** The MCP server with every tool registered. The caller connects it to a transport. */
export function createMcpServer(deps: RunDeps): McpServer {
  const server = new McpServer({ name: 'emailagent', version: VERSION }, { instructions: INSTRUCTIONS });
  const actor = (): string => {
    const name = server.server.getClientVersion()?.name ?? '';
    const clean = name.replace(/[^\w .()-]/g, '').trim().slice(0, 60);
    return clean ? `mcp-client (${clean})` : 'mcp-client';
  };
  const tool = (name: (typeof MCP_TOOLS)[number]): string => name;

  server.registerTool(
    tool('list_features'),
    {
      title: 'List features',
      description: 'The features in the feature list, when each last went to each segment, and which one the weekly run would pick next.',
      annotations: READ_ONLY,
    },
    async () => run(() => listFeatures(deps)),
  );

  server.registerTool(
    tool('get_feature'),
    {
      title: 'Read a feature',
      description:
        'Reads the feature page now and returns its title, headings, a text excerpt, facts copied word for word from it, the images cleared for email, and the writing rules. Use it before save_draft.',
      inputSchema: { feature_id: featureId },
      annotations: { ...READ_ONLY, openWorldHint: true },
    },
    async ({ feature_id }) => run(async () => briefJson(deps, await getFeatureBrief(deps, feature_id))),
  );

  server.registerTool(
    tool('list_images'),
    {
      title: 'List feature images',
      description: 'Every image listed for a feature, and whether it is cleared for email (rights, not AI-made, releases for people).',
      inputSchema: { feature_id: featureId },
      annotations: READ_ONLY,
    },
    async ({ feature_id }) => run(() => listImages(deps, feature_id)),
  );

  server.registerTool(
    tool('draft_email'),
    {
      title: 'Draft with the fixed pipeline',
      description:
        'Runs the same pipeline as the weekly job (pick, read, facts, write, QA) and saves the result as a draft. It does not ask for approval and sends nothing.',
      inputSchema: {
        feature_id: featureId.optional(),
        segment: segmentId.optional(),
      },
      annotations: { ...WRITES, openWorldHint: true },
    },
    async ({ feature_id, segment }) =>
      run(async () => {
        const result = await draftCampaign(deps, {
          kind: 'mcp',
          actor: actor(),
          requestApproval: false,
          ...(feature_id ? { featureId: feature_id } : {}),
          ...(segment ? { segment } : {}),
        });
        return { outcome: result.outcome, message: result.message, draft: result.campaign ? summary(result.campaign) : null };
      }),
  );

  server.registerTool(
    tool('save_draft'),
    {
      title: 'Save your own draft',
      description:
        'Saves an email you wrote. The page is read again and every quote must appear on it word for word; facts that fail are dropped. The link is always the feature page. Code checks (and the AI review, when on) decide between draft and blocked.',
      inputSchema: {
        feature_id: featureId,
        segment: segmentId,
        subject: z.string().min(1).max(200),
        preheader: z.string().max(300),
        paragraphs: z.array(z.string().max(3000)).min(1).max(10).describe('Exactly 3 plain-text paragraphs; no links'),
        link_text: z.string().min(1).max(200),
        image_id: z.string().max(64).nullable().optional().describe('A cleared image id from get_feature, or null'),
        image_alt: z.string().max(300).optional(),
        facts: z
          .array(z.object({ id: z.string().min(1).max(40), fact: z.string().min(1).max(1000), quote: z.string().min(1).max(1000) }))
          .max(40)
          .describe('Facts with the exact words from the page that support them'),
        claim_map: z
          .array(z.object({ sentence: z.string().min(1).max(3000), fact_ids: z.array(z.string().max(40)).max(20) }))
          .max(60)
          .describe('Every sentence about the feature, with the ids of the facts it rests on'),
      },
      annotations: { ...WRITES, openWorldHint: true },
    },
    async (args) =>
      run(async () => {
        const campaign = await saveClientDraft(deps, {
          featureId: args.feature_id,
          segment: args.segment,
          subject: args.subject,
          preheader: args.preheader,
          paragraphs: args.paragraphs,
          linkText: args.link_text,
          imageId: args.image_id ?? null,
          ...(args.image_alt !== undefined ? { imageAlt: args.image_alt } : {}),
          facts: args.facts,
          claimMap: args.claim_map.map((c) => ({ sentence: c.sentence, factIds: c.fact_ids })),
          actor: actor(),
        });
        return detail(deps, campaign);
      }),
  );

  server.registerTool(
    tool('revise_draft'),
    {
      title: 'Revise a draft',
      description:
        'Changes the wording of a draft, blocked or pending campaign and checks it again. Editing a pending campaign makes it a draft again (old approval links stop working).',
      inputSchema: {
        campaign_id: campaignId,
        subject: z.string().min(1).max(200).optional(),
        preheader: z.string().max(300).optional(),
        paragraphs: z.array(z.string().max(3000)).min(1).max(10).optional(),
        link_text: z.string().min(1).max(200).optional(),
        image_id: z.string().max(64).nullable().optional().describe('A cleared image id, or null to remove the image'),
        image_alt: z.string().max(300).optional(),
      },
      annotations: WRITES,
    },
    async (args) =>
      run(async () => {
        const edits: DraftEdits = {};
        if (args.subject !== undefined) edits.subject = args.subject;
        if (args.preheader !== undefined) edits.preheader = args.preheader;
        if (args.paragraphs !== undefined) edits.paragraphs = args.paragraphs;
        if (args.link_text !== undefined) edits.linkText = args.link_text;
        if (args.image_id !== undefined) edits.imageId = args.image_id;
        if (args.image_alt !== undefined) edits.imageAlt = args.image_alt;
        return detail(deps, await reviseDraft(deps, args.campaign_id, edits, actor()));
      }),
  );

  server.registerTool(
    tool('get_draft'),
    {
      title: 'Read a draft',
      description: 'A campaign with its wording, facts, claim map, QA result and the plain-text email as a sample reader sees it.',
      inputSchema: { campaign_id: campaignId },
      annotations: READ_ONLY,
    },
    async ({ campaign_id }) => run(() => detail(deps, deps.store.requireCampaign(campaign_id))),
  );

  server.registerTool(
    tool('request_approval'),
    {
      title: 'Ask a person to approve',
      description:
        'Emails the approvers a preview with a link to the approval page. Only a person can approve, on that page; nothing is sent before that. The draft must have passed QA.',
      inputSchema: { campaign_id: campaignId },
      annotations: WRITES,
    },
    async ({ campaign_id }) =>
      run(async () => {
        const { store, cfg, transport } = deps;
        const result = await requestApproval({ store, cfg, transport, ...(deps.now ? { now: deps.now() } : {}) }, campaign_id, actor());
        return {
          campaign_id,
          status: deps.store.requireCampaign(campaign_id).status,
          approvers_emailed: result.sentTo.length,
          expires_at: result.expiresAt,
          recipients_now: result.recipients,
        };
      }),
  );

  server.registerTool(
    tool('get_last_results'),
    {
      title: 'Results of recent emails',
      description: 'Totals for the most recent approved, sending, paused and sent campaigns: sent, bounces, complaints, unsubscribes, clicks.',
      inputSchema: { limit: z.number().int().min(1).max(20).optional().describe('How many campaigns (default 5)') },
      annotations: READ_ONLY,
    },
    async ({ limit }) => run(() => lastResults(deps, limit ?? 5)),
  );

  server.registerTool(
    tool('audience_summary'),
    {
      title: 'Audience totals',
      description: 'How many contacts each segment has and how many may be emailed. Counts only: no names or addresses.',
      annotations: READ_ONLY,
    },
    async () =>
      run(() => ({
        segments: deps.store.audienceSummary(),
        do_not_email: deps.store.suppressionCounts(),
        sending_stopped: deps.store.sendingStopped().stopped,
      })),
  );

  return server;
}

const INSTRUCTIONS = [
  'This server drafts feature emails for one company from its own website.',
  'Typical flow: list_features, get_feature, then save_draft (your own wording) or draft_email (the fixed pipeline), get_draft, revise_draft if QA asks, then request_approval.',
  'Only facts with quotes copied word for word from the feature page count. A person approves every email on a web page; you cannot approve or send.',
].join(' ');

// ---------------------------------------------------------------------------
// Tool bodies
// ---------------------------------------------------------------------------

function listFeatures(deps: RunDeps): unknown {
  const { store, cfg } = deps;
  const features = deps.features ?? loadFeatures(cfg);
  const history = store.lastFeatured();
  const pick = pickNext(features, history, cfg.segments, {
    now: deps.now ? deps.now() : new Date(),
    repeatGapWeeks: cfg.rules.repeatGapWeeks,
    lastSegment: store.lastSegment(),
  });
  return {
    segments: cfg.segments,
    features: features.map((f) => ({
      id: f.id,
      name: f.name,
      status: f.status,
      url: f.url,
      audience: f.audience,
      priority: f.priority,
      angle_hint: f.angleHint,
      cleared_images: eligibleImages(f).length,
      last_sent: Object.fromEntries(history.filter((h) => h.featureId === f.id).map((h) => [h.segment, h.at])),
    })),
    next_pick: pick ? { feature_id: pick.feature.id, segment: pick.segment, reason: pick.reason } : null,
    repeat_gap_weeks: cfg.rules.repeatGapWeeks,
  };
}

function listImages(deps: RunDeps, id: string): unknown {
  const feature = findFeature(deps, id);
  const cleared = new Set(eligibleImages(feature).map((i) => i.id));
  return {
    feature_id: feature.id,
    images: feature.images.map((i) => ({
      id: i.id,
      url: i.url,
      alt: i.alt,
      owner: i.owner,
      license: i.license,
      shows_people: i.showsPeople,
      people_release: i.peopleRelease,
      ai_made: i.aiMade,
      bytes: i.bytes,
      cleared_for_email: cleared.has(i.id),
    })),
  };
}

function briefJson(deps: RunDeps, brief: Awaited<ReturnType<typeof getFeatureBrief>>): unknown {
  const { rules } = deps.cfg;
  return {
    feature: {
      id: brief.feature.id,
      name: brief.feature.name,
      url: brief.feature.url,
      status: brief.feature.status,
      audience: brief.feature.audience,
      angle_hint: brief.feature.angleHint,
    },
    page: brief.page,
    facts: brief.facts,
    images: brief.images.map((i) => ({ id: i.id, alt: i.alt, owner: i.owner, shows_people: i.showsPeople })),
    rules: {
      paragraphs: 3,
      words: `${rules.minWords} to ${rules.maxWords} in the paragraphs and the link text together`,
      subject: `at most ${SUBJECT_MAX} characters; no "!", no words in capitals only`,
      preheader: '20 to 110 characters, adds to the subject',
      link_text: '2 to 60 characters; the link itself is always the feature page',
      no: 'links, email addresses or phone numbers in the text; hype or pressure words; claims no fact supports',
      facts: 'each quote is 4 to 40 words copied from the page word for word; at least 2 facts',
      repeat: `a feature goes to the same group at most once in ${rules.repeatGapWeeks} weeks; a draft that repeats it sooner is refused`,
      claim_map:
        'list every sentence about the feature with the ids of the facts it rests on; when this server has no AI model, every sentence of the paragraphs must be in the claim map',
    },
  };
}

function lastResults(deps: RunDeps, limit: number): unknown {
  const { store } = deps;
  const campaigns = store.listCampaigns({ status: ['approved', 'sending', 'paused', 'sent'], limit });
  return {
    campaigns: campaigns.map((c) => {
      const stats = store.campaignStats(c.id);
      return {
        ...summary(c),
        approved_at: c.approvedAt,
        send_at: c.sendAt,
        finished_at: c.sentAt,
        stats,
        rates: rates(stats),
      };
    }),
  };
}

function rates(s: CampaignStats): Record<string, string | null> {
  const pct = (n: number): string | null => (s.sent > 0 ? `${Number(((n / s.sent) * 100).toFixed(2))}%` : null);
  return { hard_bounce: pct(s.hardBounces), complaint: pct(s.complaints), unsubscribe: pct(s.unsubscribes), unique_click: pct(s.uniqueClicks) };
}

function summary(c: Campaign): Record<string, unknown> {
  return {
    id: c.id,
    status: c.status,
    feature_id: c.featureId,
    segment: c.segment,
    subject: c.subject,
    writer: c.writer,
    qa_verdict: c.qa.verdict,
    created_at: c.createdAt,
  };
}

function detail(deps: RunDeps, c: Campaign): unknown {
  const rendered = renderEmail({ ...c, campaignId: c.id }, deps.cfg, sampleRecipient(), previewLinks(deps.cfg, c, c.linkUrl));
  return {
    ...summary(c),
    preheader: c.preheader,
    paragraphs: c.paragraphs,
    link_text: c.linkText,
    link_url: c.linkUrl,
    image: c.image,
    facts: c.facts,
    claim_map: c.claimMap.map((l) => ({ sentence: l.sentence, fact_ids: l.factIds })),
    qa: {
      verdict: c.qa.verdict,
      checks: c.qa.checks.map((i) => ({ level: i.level, code: i.code, message: i.message })),
      ai: c.qa.ai ? { verdict: c.qa.ai.verdict, issues: c.qa.ai.issues } : null,
    },
    expires_at: c.expiresAt,
    plain_text_preview: rendered.text,
    next_step: nextStep(c),
  };
}

function nextStep(c: Campaign): string {
  switch (c.status) {
    case 'draft':
      return 'Passed QA. Call request_approval when it reads well.';
    case 'blocked':
      return 'Blocked by QA. Fix the block and fix items with revise_draft.';
    case 'pending_approval':
      return 'Waiting for a person to approve it on the approval page.';
    default:
      return `Status ${c.status}: nothing to do here.`;
  }
}

function findFeature(deps: RunDeps, id: string): Feature {
  const features = deps.features ?? loadFeatures(deps.cfg);
  const feature = features.find((f) => f.id === id.trim());
  if (!feature) throw new Error(`There is no feature "${id}". Call list_features for the ids.`);
  return feature;
}

/** Runs a tool body and turns the result, or the error, into one JSON text block. */
async function run(body: () => unknown): Promise<CallToolResult> {
  try {
    const value = await body();
    return { content: [{ type: 'text', text: JSON.stringify(value) }] };
  } catch (err) {
    log.warn('mcp tool failed', { error: err instanceof Error ? err.name : 'unknown' });
    return { content: [{ type: 'text', text: JSON.stringify({ error: describeFailure(err) }) }], isError: true };
  }
}

// ---------------------------------------------------------------------------
// Run directly: `node dist/mcp.js` (or `npm run mcp`)
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const envFile = loadEnvFile();
  // Clients start this from any folder: relative paths in .env are read from the folder that holds it.
  if (envFile) process.chdir(dirname(envFile));
  const cfg = loadConfig();
  const store = Store.open(cfg.databasePath);
  const transport = createTransport(cfg);
  const llm = createLlmClient(cfg);
  const server = createMcpServer({ store, cfg, transport, llm });
  await server.connect(new StdioServerTransport());
  log.info('mcp server ready', { tools: MCP_TOOLS.length, writer: llm ? cfg.llm.model : 'offline' });

  let closing = false;
  const shutdown = (): void => {
    if (closing) return;
    closing = true;
    void (async () => {
      try {
        await server.close();
        await transport.close?.();
      } finally {
        store.close();
        process.exit(0);
      }
    })();
  };
  process.stdin.on('end', shutdown);
  process.stdin.on('close', shutdown);
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

function isMain(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMain()) {
  main().catch((err: unknown) => {
    if (err instanceof ConfigError) {
      process.stderr.write(`emailagent MCP server: fix these settings in .env (or the file named by ENV_FILE):\n- ${err.problems.join('\n- ')}\n`);
    } else {
      process.stderr.write(`emailagent MCP server could not start: ${describeFailure(err)}\n`);
    }
    process.exit(1);
  });
}
