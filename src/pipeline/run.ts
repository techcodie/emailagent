/**
 * The shared core of the three doors (CLI, scheduler, MCP): the weekly run (pick a feature, read
 * its page, take facts, write, check, save, ask for approval), drafts written by an MCP client,
 * edits by a person, and cancelling. Every door calls these functions, so the rules never differ.
 */
import { requestApproval } from '../approval.js';
import type { Config, SegmentDef } from '../config.js';
import { EDITABLE_STATUSES, type Store } from '../db/store.js';
import { previewLinks, renderEmail, sampleRecipient } from '../email/render.js';
import { featuresFromStore } from '../db/features-repo.js';
import { eligibleImages, pickNext, recentSend, unsendableReason } from '../features.js';
import { AUTH_HELP } from '../llm/anthropic.js';
import { BudgetExceededError, LlmError, RunBudget, type LlmClient, type StepContext } from '../llm/client.js';
import { notifyTeam } from '../notify.js';
import { checkImage as checkImageFile, readPage as readSitePage } from '../site/reader.js';
import type {
  Campaign,
  CampaignStatus,
  ClaimLink,
  EmailContent,
  Fact,
  Feature,
  FeatureImage,
  ImageRef,
  PageContent,
  QaIssue,
  QaResult,
  RunKind,
  RunStatus,
  Transport,
} from '../types.js';
import { log } from '../util/log.js';
import { formatLocal } from '../util/time.js';
import { extractFacts, verifyQuotes } from './facts.js';
import { aiReview, codeChecks, combineQa, type ClaimRules } from './qa.js';
import { writeEmail } from './write.js';

export interface RunDeps {
  store: Store;
  cfg: Config;
  llm: LlmClient | null;
  transport: Transport;
  now?: () => Date;
  /** Reads a feature page. Defaults to the reader's readPage (tests inject a fake). */
  readPage?: (url: string, cfg: Config) => Promise<PageContent>;
  /** The feature register. Defaults to the database (features.yaml imported once). */
  features?: Feature[];
  /** Checks an image whose size is not in features.yaml. Defaults to the reader's checkImage. */
  checkImage?: (url: string, cfg: Config) => Promise<{ ok: boolean; problem: string | null }>;
}

export type DraftOutcome = 'pending_approval' | 'draft' | 'blocked' | 'skipped' | 'failed';

export interface DraftOptions {
  kind: RunKind;
  actor: string;
  featureId?: string;
  segment?: string;
  requestApproval: boolean;
}

export interface DraftResult {
  runId: number;
  campaign: Campaign | null;
  outcome: DraftOutcome;
  message: string;
}

export interface FeatureBrief {
  feature: Feature;
  page: { title: string; description: string; headings: string[]; excerpt: string };
  facts: Fact[];
  images: FeatureImage[];
}

export interface ClientDraftInput {
  featureId: string;
  segment: string;
  subject: string;
  preheader: string;
  paragraphs: string[];
  linkText: string;
  imageId: string | null;
  imageAlt?: string;
  claimMap: ClaimLink[];
  facts: Fact[];
  actor: string;
}

export type DraftEdits = Partial<{
  subject: string;
  preheader: string;
  paragraphs: string[];
  linkText: string;
  imageId: string | null;
  imageAlt: string;
}>;

/** A QA "fix" sends the draft back to the writer at most this many times. */
export const MAX_REWRITES = 2;
const RECENT_SUBJECTS = 8;
const EXCERPT_CHARS = 8000;
const MIN_FACTS = 2;

const RUN_STATUS: Record<DraftOutcome, Exclude<RunStatus, 'running'>> = {
  pending_approval: 'ok',
  draft: 'ok',
  blocked: 'blocked',
  skipped: 'skipped',
  failed: 'failed',
};

/** Longest text accepted for each field a client or person sends (the QA checks judge the rest). */
const LIMITS = {
  subject: 200,
  preheader: 300,
  paragraph: 3000,
  paragraphs: 10,
  linkText: 200,
  imageAlt: 300,
  facts: 40,
  factText: 1000,
  claims: 60,
  actor: 200,
} as const;

// ---------------------------------------------------------------------------
// The weekly (or manual) run
// ---------------------------------------------------------------------------

/**
 * Drafts one campaign: pick, read, facts, write, QA (rewriting at most twice on "fix"), save, and
 * ask for approval when asked and QA passed. Never throws: every failure ends the run as "failed"
 * with a plain message. Weekly runs that end blocked or failed alert the team.
 */
export async function draftCampaign(deps: RunDeps, opts: DraftOptions): Promise<DraftResult> {
  const { store } = deps;
  const runId = store.startRun(opts.kind);
  let result: DraftResult;
  try {
    result = await runDraft(deps, opts, runId);
  } catch (err) {
    result = { runId, campaign: null, outcome: 'failed', message: describeFailure(err) };
    log.error('draft run failed', { runId, kind: opts.kind, error: err instanceof Error ? err.name : 'unknown' });
  }
  store.finishRun(runId, RUN_STATUS[result.outcome], result.message.slice(0, 2000));
  store.audit(opts.actor, 'run.draft', result.campaign?.id ?? null, { runId, kind: opts.kind, outcome: result.outcome });
  log.info('draft run finished', { runId, kind: opts.kind, outcome: result.outcome, campaignId: result.campaign?.id ?? null });
  if (opts.kind === 'weekly' && (result.outcome === 'blocked' || result.outcome === 'failed')) {
    await notifyTeam(deps, `Weekly draft ${result.outcome}`, teamAlert(result));
  }
  return result;
}

async function runDraft(deps: RunDeps, opts: DraftOptions, runId: number): Promise<DraftResult> {
  const { store, cfg } = deps;
  const now = clock(deps);
  const done = (outcome: DraftOutcome, message: string, campaign: Campaign | null = null): DraftResult => ({
    runId,
    campaign,
    outcome,
    message,
  });

  if (opts.kind === 'weekly') {
    const open = store.openCampaigns();
    if (open.length > 0) {
      const list = open.map((c) => `#${c.id} (${c.status})`).join(', ');
      return done('skipped', `Skipped: campaign ${list} is still open, and we send at most one email a week.`);
    }
  }

  const choice = chooseFeature(deps, featureList(deps), opts, now);
  if (!choice.ok) return done(choice.outcome, choice.message);
  const { feature, segment, reason, repeatNote } = choice;

  let page: PageContent;
  try {
    page = await (deps.readPage ?? readSitePage)(feature.url, cfg);
  } catch (err) {
    return done('failed', `The page of "${feature.name}" (${feature.url}) could not be read: ${errorText(err)}`);
  }

  const ctx = stepContext(deps, runId, null);
  const facts = await extractFacts(deps.llm, page, feature, cfg, ctx);
  if (facts.facts.length < MIN_FACTS) {
    const notes = facts.notes.length > 0 ? ` Notes: ${facts.notes.join(' ')}` : '';
    return done(
      'blocked',
      `Only ${facts.facts.length} verified fact(s) could be taken from ${feature.url}; at least ${MIN_FACTS} are needed, so no email was written.${notes}`,
    );
  }

  const pictures = await usableImages(deps, feature);
  const draft = await writeAndCheck(deps, ctx, { feature, segment, facts: facts.facts, images: pictures.images }, now);
  const qa = withNotes(draft.qa, [
    ...(repeatNote ? [note('repeat_note', repeatNote)] : []),
    ...facts.notes.map((message) => note('facts_note', message)),
    ...pictures.notes.map((message) => note('image_note', message)),
    ...draft.notes.map((message) => note('writer_note', message)),
  ]);
  const campaign = store.createCampaign({
    runId,
    featureId: feature.id,
    segment: segment.id,
    status: qa.verdict === 'pass' ? 'draft' : 'blocked',
    ...draft.content,
    facts: facts.facts,
    claimMap: draft.claimMap,
    qa,
    writer: draft.writer,
  });
  store.linkRunToCampaign(runId, campaign.id);
  store.audit(opts.actor, 'campaign.draft', campaign.id, {
    runId,
    kind: opts.kind,
    verdict: qa.verdict,
    writer: draft.writer,
    rewrites: draft.rewrites,
    facts: facts.facts.length,
    pick: reason,
  });

  const title = `Draft #${campaign.id} ("${feature.name}" for ${segment.label})`;
  if (qa.verdict !== 'pass') return done('blocked', `${title} was blocked by QA: ${qaProblems(qa)}`, campaign);
  if (!opts.requestApproval) return done('draft', `${title} passed QA. Ask for approval when you are ready.`, campaign);
  return askForApproval(deps, campaign, title, opts.actor, now, runId);
}

async function askForApproval(
  deps: RunDeps,
  campaign: Campaign,
  title: string,
  actor: string,
  now: Date,
  runId: number,
): Promise<DraftResult> {
  const { store, cfg } = deps;
  try {
    const sent = await requestApproval({ store, cfg, transport: deps.transport, now }, campaign.id, actor);
    const updated = store.requireCampaign(campaign.id);
    const expires = formatLocal(new Date(sent.expiresAt), cfg.schedule.timezone);
    const message =
      sent.sentTo.length > 0
        ? `${title} passed QA. Approval emails went to ${sent.sentTo.length} approver(s); the request expires ${expires}.`
        : `${title} passed QA and waits for approval, but no approval email could be sent. Check the mail settings, then ask for approval again.`;
    return { runId, campaign: updated, outcome: 'pending_approval', message };
  } catch (err) {
    const updated = store.requireCampaign(campaign.id);
    return { runId, campaign: updated, outcome: 'draft', message: `${title} passed QA, but approval could not be requested: ${errorText(err)}` };
  }
}

// ---------------------------------------------------------------------------
// Choosing the feature
// ---------------------------------------------------------------------------

type Choice =
  | { ok: true; feature: Feature; segment: SegmentDef; reason: string; repeatNote: string | null }
  | { ok: false; outcome: 'blocked' | 'failed'; message: string };

function chooseFeature(deps: RunDeps, features: readonly Feature[], opts: DraftOptions, now: Date): Choice {
  const { store, cfg } = deps;
  const fail = (outcome: 'blocked' | 'failed', message: string): Choice => ({ ok: false, outcome, message });
  const wanted = opts.segment?.trim() || undefined;
  if (wanted !== undefined && !cfg.segments.some((s) => s.id === wanted)) {
    return fail('failed', `"${wanted}" is not a segment. Use one of: ${cfg.segments.map((s) => s.id).join(', ')}.`);
  }
  const pickOpts = { now, lastSegment: store.lastSegment(), ...(wanted ? { preferSegment: wanted } : {}) };
  const history = store.lastFeatured();

  if (opts.featureId !== undefined) {
    const feature = features.find((f) => f.id === opts.featureId);
    if (!feature) return fail('failed', `There is no feature "${opts.featureId}" in Features.`);
    const unsendable = unsendableReason(feature);
    if (unsendable) return fail('failed', unsendable);
    if (wanted !== undefined && !feature.audience.includes(wanted)) {
      return fail('failed', `"${feature.name}" is not for ${segmentLabel(cfg, wanted)}; its audience is ${feature.audience.join(', ')}.`);
    }
    // A person at the terminal may repeat a feature inside the gap (the approver sees a warning);
    // an MCP client may not.
    const byPerson = opts.kind !== 'mcp';
    const gapWeeks = cfg.rules.repeatGapWeeks;
    const pick = pickNext([feature], history, cfg.segments, { ...pickOpts, repeatGapWeeks: byPerson ? 0 : gapWeeks });
    const segment = pick ? cfg.segments.find((s) => s.id === pick.segment) : undefined;
    if (!pick || !segment || (wanted !== undefined && pick.segment !== wanted)) {
      if (byPerson) return fail('failed', `"${feature.name}" has no audience segment that is configured in SEGMENTS.`);
      return fail('blocked', `"${feature.name}" went to ${wanted ? segmentLabel(cfg, wanted) : 'its groups'} within the last ${gapWeeks} weeks, and no feature goes to the same group again sooner. Choose another feature.`);
    }
    const last = recentSend(history, feature.id, segment.id, now, gapWeeks);
    const repeatNote = last
      ? `"${feature.name}" went to ${segment.label} on ${formatLocal(last, cfg.schedule.timezone)}, within the ${gapWeeks}-week repeat gap; a person chose to send it again.`
      : null;
    return { ok: true, feature, segment, reason: `Chosen by ${byPerson ? 'hand' : 'the MCP client'}. ${pick.reason}`, repeatNote };
  }

  const pick = pickNext(features, history, cfg.segments, { ...pickOpts, repeatGapWeeks: cfg.rules.repeatGapWeeks });
  const segment = pick ? cfg.segments.find((s) => s.id === pick.segment) : undefined;
  if (!pick || !segment || (wanted !== undefined && pick.segment !== wanted)) {
    const forWhom = wanted ? ` for ${segmentLabel(cfg, wanted)}` : '';
    const anyLive = features.some((f) => unsendableReason(f) === null);
    return fail(
      'blocked',
      anyLive
        ? `Every feature that is ready${forWhom} was in an email in the last ${cfg.rules.repeatGapWeeks} weeks. Add another feature in Features, or wait a week.`
        : `There is no feature ready to write about yet${forWhom}. Add one in Features, with a picture you own, switch it on, then press Draft now again.`,
    );
  }
  return { ok: true, feature: pick.feature, segment, reason: pick.reason, repeatNote: null };
}

// ---------------------------------------------------------------------------
// Writing and checking
// ---------------------------------------------------------------------------

interface DraftInput {
  feature: Feature;
  segment: SegmentDef;
  facts: readonly Fact[];
  images: readonly FeatureImage[];
}

interface CheckedDraft {
  content: EmailContent;
  claimMap: ClaimLink[];
  notes: string[];
  writer: string;
  qa: QaResult;
  rewrites: number;
}

async function writeAndCheck(deps: RunDeps, ctx: StepContext, input: DraftInput, now: Date): Promise<CheckedDraft> {
  let qaNotes: string[] = [];
  for (let rewrites = 0; ; rewrites += 1) {
    const out = await writeEmail(
      deps.llm,
      { ...input, recentSubjects: deps.store.recentSubjects(RECENT_SUBJECTS), qaNotes },
      deps.cfg,
      ctx,
    );
    const qa = await reviewDraft(deps, ctx, { ...input, content: out.content, claimMap: out.claimMap }, now, null);
    // The offline template writes the same draft every time, so a rewrite cannot help it.
    if (qa.verdict !== 'fix' || rewrites >= MAX_REWRITES || deps.llm === null) return { ...out, qa, rewrites };
    qaNotes = rewriteNotes(qa);
    log.info('draft sent back for a rewrite', { runId: ctx.runId, rewrite: rewrites + 1 });
  }
}

interface ReviewInput {
  content: EmailContent;
  facts: readonly Fact[];
  claimMap: readonly ClaimLink[];
  feature: Feature;
  segment: SegmentDef;
  claimRules?: ClaimRules;
  droppedFactIds?: readonly string[];
}

/** Code checks on the email as a sample reader would get it, then the AI review when there is a model. */
async function reviewDraft(deps: RunDeps, ctx: StepContext, input: ReviewInput, now: Date, campaign: Campaign | null): Promise<QaResult> {
  const { cfg } = deps;
  const rendered = renderEmail(
    { ...input.content, campaignId: campaign?.id ?? null, featureId: input.feature.id, segment: input.segment.id },
    cfg,
    sampleRecipient(),
    previewLinks(cfg, campaign, input.content.linkUrl),
  );
  const checks = codeChecks({
    content: input.content,
    facts: input.facts,
    claimMap: input.claimMap,
    feature: input.feature,
    rendered,
    cfg,
    ...(input.claimRules ? { claimRules: input.claimRules } : {}),
    ...(input.droppedFactIds ? { droppedFactIds: input.droppedFactIds } : {}),
  });
  const ai = deps.llm
    ? await aiReview(deps.llm, { content: input.content, facts: input.facts, checks, renderedText: rendered.text, segment: input.segment }, cfg, ctx)
    : null;
  return combineQa(checks, ai, now);
}

/** What the writer must change: every block and fix issue, and the AI reviewer's notes. */
function rewriteNotes(qa: QaResult): string[] {
  return [
    ...qa.checks.filter((c) => c.level === 'block' || c.level === 'fix').map((c) => `${c.message} (${c.code})`),
    ...(qa.ai?.issues ?? []).map((issue) => `Reviewer: ${issue}`),
  ];
}

function note(code: string, message: string): QaIssue {
  return { level: 'warn', code, message };
}

/** Notes are warnings for the approver; they never change the verdict. */
function withNotes(qa: QaResult, notes: readonly QaIssue[]): QaResult {
  return { ...qa, checks: [...qa.checks, ...notes] };
}

function qaProblems(qa: QaResult): string {
  const problems = [
    ...qa.checks.filter((c) => c.level === 'block' || c.level === 'fix').map((c) => c.message),
    ...(qa.ai && qa.ai.verdict !== 'pass' ? qa.ai.issues.map((issue) => `AI review: ${issue}`) : []),
  ];
  return problems.length > 0 ? problems.slice(0, 8).join(' ') : 'see the QA checks.';
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

/** Images cleared for email whose file is fine: known sizes are checked here, unknown ones over the network. */
async function usableImages(deps: RunDeps, feature: Feature): Promise<{ images: FeatureImage[]; notes: string[] }> {
  const { cfg } = deps;
  const images: FeatureImage[] = [];
  const notes: string[] = [];
  for (const image of eligibleImages(feature)) {
    if (image.bytes !== null) {
      if (image.bytes <= cfg.rules.maxImageBytes) images.push(image);
      else notes.push(`Image "${image.id}" was left out: it is ${image.bytes} bytes, over MAX_IMAGE_BYTES (${cfg.rules.maxImageBytes}).`);
      continue;
    }
    const check = await (deps.checkImage ?? checkImageFile)(image.url, cfg);
    if (check.ok) images.push(image);
    else notes.push(`Image "${image.id}" was left out: ${check.problem ?? 'the file could not be checked'}.`);
  }
  return { images, notes };
}

async function chosenImage(deps: RunDeps, feature: Feature, imageId: string, alt: string | undefined): Promise<ImageRef> {
  const id = imageId.trim();
  const listed = feature.images.find((i) => i.id === id);
  if (!listed) throw new Error(`"${feature.name}" has no picture "${id}" in Features.`);
  if (!eligibleImages(feature).includes(listed)) {
    throw new Error(`Image "${id}" is not cleared for email (it must be owned or licensed, not AI-made, and show people only with a release).`);
  }
  const { images, notes } = await usableImages(deps, { ...feature, images: [listed] });
  if (images.length === 0) throw new Error(notes[0] ?? `Image "${id}" cannot be used.`);
  const text = limit(alt?.trim() || listed.alt.trim(), LIMITS.imageAlt, 'The image alt text');
  return { id: listed.id, url: listed.url, alt: text };
}

// ---------------------------------------------------------------------------
// MCP and person edits
// ---------------------------------------------------------------------------

/**
 * What a writer needs to know about a feature: the page (title, description, headings, a text
 * excerpt), facts taken from it without AI (sentences copied word for word) and the usable images.
 */
export async function getFeatureBrief(deps: RunDeps, featureId: string): Promise<FeatureBrief> {
  const feature = requireFeature(featureList(deps), featureId);
  const page = await (deps.readPage ?? readSitePage)(feature.url, deps.cfg);
  const { facts } = await extractFacts(null, page, feature, deps.cfg, stepContext(deps, null, null));
  const { images } = await usableImages(deps, feature);
  return {
    feature,
    page: { title: page.title, description: page.description, headings: page.headings, excerpt: excerpt(page.text) },
    facts,
    images,
  };
}

/**
 * Saves a draft written by an MCP client. The page is read again and every quote checked word
 * for word; facts that fail are dropped before QA. The link is always the feature page, and the
 * image must be one of the feature's cleared images. Passing QA makes it a draft, else blocked.
 */
export async function saveClientDraft(deps: RunDeps, input: ClientDraftInput): Promise<Campaign> {
  const { store, cfg } = deps;
  const now = clock(deps);
  const actor = requireActor(input.actor);
  const feature = requireFeature(featureList(deps), input.featureId);
  const unsendable = unsendableReason(feature);
  if (unsendable) throw new Error(unsendable);
  const segment = requireSegment(cfg, input.segment);
  if (!feature.audience.includes(segment.id)) {
    throw new Error(`"${feature.name}" is not for ${segment.label}; its audience is ${feature.audience.join(', ')}.`);
  }
  const last = recentSend(store.lastFeatured(), feature.id, segment.id, now, cfg.rules.repeatGapWeeks);
  if (last) {
    throw new Error(
      `"${feature.name}" went to ${segment.label} on ${formatLocal(last, cfg.schedule.timezone)}, and no feature goes to the same group again within ${cfg.rules.repeatGapWeeks} weeks. Choose another feature or group.`,
    );
  }
  const content = clientContent(input, feature, input.imageId === null ? null : await chosenImage(deps, feature, input.imageId, input.imageAlt));
  const facts = checkedFacts(input.facts);
  const claimMap = checkedClaims(input.claimMap);

  const runId = store.startRun('mcp');
  try {
    const page = await (deps.readPage ?? readSitePage)(feature.url, cfg);
    const { verified, rejected } = verifyQuotes(facts, page.text);
    // Without an AI review nothing else reads the wording, so every sentence must rest on a fact.
    const review: ReviewInput = {
      content,
      facts: verified,
      claimMap,
      feature,
      segment,
      claimRules: deps.llm ? 'writer' : 'strict',
      droppedFactIds: rejected.map((r) => r.fact.id).filter(Boolean),
    };
    const reviewed = await reviewDraft(deps, stepContext(deps, runId, null), review, now, null);
    const qa = withNotes(
      reviewed,
      rejected.map((r) => note('facts_note', `Fact "${r.fact.id || '(no id)'}" was dropped: ${r.reason}`)),
    );
    const campaign = store.createCampaign({
      runId,
      featureId: feature.id,
      segment: segment.id,
      status: qa.verdict === 'pass' ? 'draft' : 'blocked',
      ...content,
      facts: verified,
      claimMap,
      qa,
      writer: 'mcp-client',
    });
    store.linkRunToCampaign(runId, campaign.id);
    store.audit(actor, 'campaign.client_draft', campaign.id, {
      runId,
      verdict: qa.verdict,
      factsGiven: facts.length,
      factsKept: verified.length,
    });
    store.finishRun(runId, qa.verdict === 'pass' ? 'ok' : 'blocked', `Client draft #${campaign.id}: QA ${qa.verdict}`);
    log.info('client draft saved', { runId, campaignId: campaign.id, verdict: qa.verdict, dropped: rejected.length });
    return campaign;
  } catch (err) {
    store.finishRun(runId, 'failed', describeFailure(err).slice(0, 2000));
    throw err;
  }
}

/**
 * Changes what readers will see, then checks the email again. The link stays the feature page.
 * Editing a pending campaign makes it a draft again, so the old approval links stop working.
 */
export async function reviseDraft(deps: RunDeps, campaignId: number, edits: DraftEdits, actor: string): Promise<Campaign> {
  const { store, cfg } = deps;
  const who = requireActor(actor);
  const current = store.getCampaign(campaignId);
  if (!current) throw new Error(`Campaign ${campaignId} does not exist.`);
  if (!EDITABLE_STATUSES.includes(current.status)) {
    throw new Error(`Campaign ${campaignId} is ${current.status}; only a draft, blocked or pending campaign can be edited.`);
  }
  const fields = Object.entries(edits)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key);
  if (fields.length === 0) throw new Error('Nothing to change: give at least one field to edit.');
  const feature = requireFeature(featureList(deps), current.featureId);
  const segment = requireSegment(cfg, current.segment);

  const content: EmailContent = {
    subject: edits.subject === undefined ? current.subject : limit(edits.subject.trim(), LIMITS.subject, 'The subject'),
    preheader: edits.preheader === undefined ? current.preheader : limit(edits.preheader.trim(), LIMITS.preheader, 'The preheader'),
    paragraphs: edits.paragraphs === undefined ? current.paragraphs : checkedParagraphs(edits.paragraphs),
    linkText: edits.linkText === undefined ? current.linkText : limit(edits.linkText.trim(), LIMITS.linkText, 'The link text'),
    linkUrl: current.linkUrl,
    image: await revisedImage(deps, feature, current.image, edits),
  };
  const ctx = stepContext(deps, null, campaignId);
  const writer = /^mcp\b/i.test(who) ? 'mcp-client' : 'person';
  // The claim map is the original writer's. A person answers for their own edit; an MCP client
  // with no AI review behind it may only keep sentences the map backs with facts.
  const claimRules: ClaimRules = writer === 'mcp-client' && !deps.llm ? 'strict' : 'edited';
  const review: ReviewInput = { content, facts: current.facts, claimMap: current.claimMap, feature, segment, claimRules };
  const reviewed = await reviewDraft(deps, ctx, review, clock(deps), current);
  // Notes about the facts and a repeat still apply; notes about the old wording do not.
  const qa = withNotes(reviewed, current.qa.checks.filter((c) => c.code === 'facts_note' || c.code === 'repeat_note'));
  const updated = store.updateContent(campaignId, { content, qa, writer, status: qa.verdict === 'pass' ? 'draft' : 'blocked' });
  store.audit(who, 'campaign.edit', campaignId, { fields, verdict: qa.verdict, previousStatus: current.status });
  log.info('campaign edited', { campaignId, verdict: qa.verdict, fields: fields.length });
  return updated;
}

async function revisedImage(deps: RunDeps, feature: Feature, current: ImageRef | null, edits: DraftEdits): Promise<ImageRef | null> {
  if (edits.imageId === null) return null;
  if (edits.imageId !== undefined) return chosenImage(deps, feature, edits.imageId, edits.imageAlt);
  if (edits.imageAlt === undefined || current === null) {
    if (edits.imageAlt !== undefined) throw new Error('The email has no image, so there is no alt text to change.');
    return current;
  }
  return { ...current, alt: limit(edits.imageAlt.trim(), LIMITS.imageAlt, 'The image alt text') };
}

/** Statuses a campaign can be cancelled from: anything not finished. */
const CANCELLABLE: readonly CampaignStatus[] = ['draft', 'blocked', 'pending_approval', 'approved', 'sending', 'paused'];

/** A person cancels a campaign that has not finished, with a note. Nothing more is sent for it. */
export function cancelCampaign(deps: { store: Store }, campaignId: number, by: string, note: string): void {
  const { store } = deps;
  const who = requireActor(by);
  const text = note.trim();
  if (!text) throw new Error('A note is required to cancel a campaign.');
  const campaign = store.getCampaign(campaignId);
  if (!campaign) throw new Error(`Campaign ${campaignId} does not exist.`);
  if (!store.transition(campaignId, CANCELLABLE, 'cancelled', { decisionNote: text.slice(0, 1000) })) {
    throw new Error(`Campaign ${campaignId} is ${campaign.status}; only a campaign that has not finished can be cancelled.`);
  }
  store.audit(who, 'campaign.cancel', campaignId, { note: text, from: campaign.status, notSent: store.countQueued(campaignId) });
  log.info('campaign cancelled', { campaignId, from: campaign.status });
}

/** A plain-English reason for a failure, with the fix for missing Anthropic credentials. */
export function describeFailure(err: unknown): string {
  if (err instanceof LlmError) return err.kind === 'auth' ? AUTH_HELP : `The AI step failed (${err.kind}): ${err.message}`;
  if (err instanceof BudgetExceededError) return err.message;
  return errorText(err);
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function clock(deps: RunDeps): Date {
  return deps.now ? deps.now() : new Date();
}

function stepContext(deps: RunDeps, runId: number | null, campaignId: number | null): StepContext {
  return { store: deps.store, runId, campaignId, budget: new RunBudget(deps.cfg.llm.runBudgetInr, deps.cfg.llm.usdInr) };
}

function featureList(deps: RunDeps): Feature[] {
  return deps.features ?? featuresFromStore(deps.store, deps.cfg);
}

function requireFeature(features: readonly Feature[], featureId: string): Feature {
  const feature = features.find((f) => f.id === featureId.trim());
  if (!feature) throw new Error(`There is no feature "${featureId}" in the features file.`);
  return feature;
}

function requireSegment(cfg: Config, id: string): SegmentDef {
  const segment = cfg.segments.find((s) => s.id === id.trim());
  if (!segment) throw new Error(`"${id}" is not a segment. Use one of: ${cfg.segments.map((s) => s.id).join(', ')}.`);
  return segment;
}

function segmentLabel(cfg: Config, id: string): string {
  return cfg.segments.find((s) => s.id === id)?.label ?? id;
}

function requireActor(actor: string): string {
  const who = typeof actor === 'string' ? actor.trim() : '';
  if (!who) throw new Error('Say who is making this change.');
  return limit(who, LIMITS.actor, 'The name');
}

function limit(value: string, max: number, label: string): string {
  if (Array.from(value).length > max) throw new Error(`${label} is longer than ${max} characters.`);
  return value;
}

function checkedParagraphs(paragraphs: readonly string[]): string[] {
  if (!Array.isArray(paragraphs) || paragraphs.length > LIMITS.paragraphs) {
    throw new Error(`Give the paragraphs as a list of at most ${LIMITS.paragraphs}.`);
  }
  return paragraphs.map((p, i) => limit(String(p).trim(), LIMITS.paragraph, `Paragraph ${i + 1}`));
}

function clientContent(input: ClientDraftInput, feature: Feature, image: ImageRef | null): EmailContent {
  return {
    subject: limit(input.subject.trim(), LIMITS.subject, 'The subject'),
    preheader: limit(input.preheader.trim(), LIMITS.preheader, 'The preheader'),
    paragraphs: checkedParagraphs(input.paragraphs),
    linkText: limit(input.linkText.trim(), LIMITS.linkText, 'The link text'),
    linkUrl: feature.url,
    image,
  };
}

function checkedFacts(facts: readonly Fact[]): Fact[] {
  if (!Array.isArray(facts) || facts.length > LIMITS.facts) throw new Error(`Give at most ${LIMITS.facts} facts.`);
  return facts.map((f, i) => ({
    id: limit(String(f.id ?? '').trim(), 40, `Fact ${i + 1}'s id`),
    fact: limit(String(f.fact ?? '').trim(), LIMITS.factText, `Fact ${i + 1}`),
    quote: limit(String(f.quote ?? '').trim(), LIMITS.factText, `Fact ${i + 1}'s quote`),
  }));
}

function checkedClaims(claims: readonly ClaimLink[]): ClaimLink[] {
  if (!Array.isArray(claims) || claims.length > LIMITS.claims) throw new Error(`Give at most ${LIMITS.claims} claims.`);
  return claims.map((c, i) => ({
    sentence: limit(String(c.sentence ?? '').trim(), LIMITS.paragraph, `Claim ${i + 1}`),
    factIds: idList(c.factIds),
  }));
}

function idList(value: unknown): string[] {
  const ids: readonly unknown[] = Array.isArray(value) ? value : [];
  return ids.map((id) => String(id).trim()).filter(Boolean).slice(0, 20);
}

/** The start of the page text, cut at a word, for an MCP client to read and quote from. */
function excerpt(text: string): string {
  if (text.length <= EXCERPT_CHARS) return text;
  const head = text.slice(0, EXCERPT_CHARS);
  const space = head.lastIndexOf(' ');
  return `${space > EXCERPT_CHARS * 0.8 ? head.slice(0, space) : head}…`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function teamAlert(result: DraftResult): string {
  const lines = [`The weekly draft run #${result.runId} ended ${result.outcome}.`, '', result.message, ''];
  const id = result.campaign?.id;
  if (id !== undefined && result.outcome === 'blocked') {
    lines.push(
      'What to do:',
      `- Read it: outreach show ${id}`,
      `- Fix the wording: outreach edit ${id} --subject "..." (or the paragraph and link-text options)`,
      `- Then ask for approval: outreach request-approval ${id}`,
    );
  } else if (result.outcome === 'blocked') {
    lines.push('What to do: check the feature page and the features file, then run "outreach draft" again.');
  } else {
    lines.push('What to do: fix the problem above, then run "outreach draft" again.');
  }
  return lines.join('\n');
}
