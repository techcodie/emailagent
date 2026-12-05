/**
 * "This week" on Home: where the weekly email stands (feature picked → draft written → waiting
 * for your OK → scheduled → sending → done) and the one thing to do next, as a big button.
 */
import type { NextAction, ThisWeek, ThisWeekStep, ThisWeekStepId } from '../api/contract.js';
import { hasRole, type AuthUser } from '../auth/types.js';
import type { Config } from '../config.js';
import { getFeatureRecord, listFeatures } from '../db/features-repo.js';
import type { Store } from '../db/store.js';
import { unsendableReason } from '../features.js';
import type { Runtime } from '../runtime.js';
import type { Campaign } from '../types.js';
import { nextCronRun } from '../util/time.js';

const WEEK_MS = 7 * 86_400_000;

/** "Monday 14 Dec at 10:00" in the company's time zone: how a person says it. */
export function friendlyWhen(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timezone }).formatToParts(date);
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('weekday')} ${get('day')} ${get('month')} at ${get('hour')}:${get('minute')}`;
}

const STEP_LABELS: Record<ThisWeekStepId, string> = {
  feature_picked: 'Feature picked',
  draft_written: 'Draft written',
  waiting_for_ok: 'Waiting for your OK',
  scheduled: 'Scheduled',
  sending: 'Sending',
  done: 'Done',
};
const STEP_ORDER: readonly ThisWeekStepId[] = ['feature_picked', 'draft_written', 'waiting_for_ok', 'scheduled', 'sending', 'done'];

type Row = Record<string, unknown>;

/**
 * The email Home talks about: the newest one still in progress (waiting, scheduled, sending or
 * paused), else the newest one from the last seven days, else none.
 */
export function currentCampaign(store: Store, now: Date): Campaign | null {
  const open = store.openCampaigns()[0];
  if (open) return open;
  const newest = store.listCampaigns({ limit: 1 })[0];
  if (!newest) return null;
  const last = Date.parse(newest.sentAt ?? newest.updatedAt ?? newest.createdAt);
  return now.getTime() - last <= WEEK_MS ? newest : null;
}

export function featureNameOf(store: Store, featureId: string): string {
  return getFeatureRecord(store, featureId)?.name ?? featureId;
}

export function segmentLabelOf(cfg: Config, segment: string): string {
  return cfg.segments.find((s) => s.id === segment)?.label ?? segment;
}

/** Where the stepper stops for each status, and whether that step is a problem. */
function position(c: Campaign): { index: number; problem: boolean; finished: boolean } {
  switch (c.status) {
    case 'blocked':
    case 'failed':
      return { index: 1, problem: true, finished: false };
    case 'draft':
    case 'pending_approval':
      return { index: 2, problem: false, finished: false };
    case 'rejected':
    case 'expired':
      return { index: 2, problem: true, finished: false };
    case 'approved':
      return { index: 3, problem: false, finished: false };
    case 'sending':
      return { index: 4, problem: false, finished: false };
    case 'paused':
      return { index: 4, problem: true, finished: false };
    case 'cancelled':
      return { index: c.approvedAt ? 4 : 2, problem: true, finished: false };
    case 'sent':
      return { index: 5, problem: false, finished: true };
  }
}

function stepDetail(rt: Runtime, c: Campaign, id: ThisWeekStepId): { at: string | null; detail: string | null } {
  const tz = rt.cfg.schedule.timezone;
  switch (id) {
    case 'feature_picked':
      return { at: c.createdAt, detail: `${featureNameOf(rt.store, c.featureId)}, for ${lowerFirst(segmentLabelOf(rt.cfg, c.segment))}` };
    case 'draft_written':
      if (c.status === 'blocked') return { at: c.createdAt, detail: `Stopped by the checks: ${firstBlock(c) ?? 'see the email'}` };
      if (c.status === 'failed') return { at: c.createdAt, detail: 'The draft could not be finished.' };
      return { at: c.createdAt, detail: `“${c.subject}”` };
    case 'waiting_for_ok':
      if (c.status === 'rejected') return { at: c.updatedAt, detail: c.decisionNote ? `Not approved: ${c.decisionNote}` : 'Not approved' };
      if (c.status === 'expired') return { at: c.updatedAt, detail: 'The time to approve ran out.' };
      if (c.status === 'draft') return { at: null, detail: 'Ready for your OK.' };
      if (c.approvedAt) return { at: c.approvedAt, detail: c.approvedBy ? `By ${shortName(c.approvedBy)}` : null };
      return { at: c.approvalRequestedAt, detail: c.expiresAt ? `Open until ${friendlyWhen(new Date(c.expiresAt), tz)}` : null };
    case 'scheduled':
      return { at: c.approvedAt, detail: c.sendAt ? `Sends on ${friendlyWhen(new Date(c.sendAt), tz)}` : null };
    case 'sending': {
      if (c.status === 'paused') return { at: c.updatedAt, detail: `Paused: ${c.pausedReason ?? 'stopped by a person'}` };
      const sent = sentCount(rt.store, c.id);
      return { at: firstSentAt(rt.store, c.id), detail: sent > 0 ? `${sent} sent so far` : null };
    }
    case 'done':
      return { at: c.sentAt, detail: c.status === 'sent' ? `Sent to ${sentCount(rt.store, c.id)} people` : null };
  }
}

/** "Costume teams in film and OTT" → "costume teams in film and OTT": only the first letter changes. */
function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function shortName(actor: string): string {
  const m = /^app \((.+)\)$/.exec(actor);
  return m?.[1] ?? actor;
}

function firstBlock(c: Campaign): string | null {
  return c.qa.checks.find((x) => x.level === 'block')?.message ?? null;
}

function sentCount(store: Store, id: number): number {
  const row = store.db.prepare("SELECT COUNT(*) AS n FROM recipients WHERE campaign_id = ? AND status = 'sent'").get(id) as Row;
  return Number(row.n ?? 0);
}

function firstSentAt(store: Store, id: number): string | null {
  const row = store.db.prepare("SELECT MIN(sent_at) AS at FROM recipients WHERE campaign_id = ? AND status = 'sent'").get(id) as Row;
  return typeof row.at === 'string' ? row.at : null;
}

export function buildSteps(rt: Runtime, c: Campaign | null): ThisWeekStep[] {
  if (!c) return STEP_ORDER.map((id) => ({ id, label: STEP_LABELS[id], state: 'upcoming', at: null, detail: null }));
  const pos = position(c);
  return STEP_ORDER.map((id, i) => {
    const state: ThisWeekStep['state'] = pos.finished || i < pos.index ? 'done' : i === pos.index ? (pos.problem ? 'problem' : 'current') : 'upcoming';
    const { at, detail } = state === 'upcoming' ? { at: null, detail: null } : stepDetail(rt, c, id);
    return { id, label: stepLabel(id, state), state, at, detail };
  });
}

/** A finished approval step reads "Approved", not "Waiting for your OK". */
function stepLabel(id: ThisWeekStepId, state: ThisWeekStep['state']): string {
  return id === 'waiting_for_ok' && state === 'done' ? 'Approved' : STEP_LABELS[id];
}

function headline(rt: Runtime, c: Campaign | null, nextDraftAt: Date | null): string {
  if (!c) {
    const which = rt.store.listCampaigns({ limit: 1 }).length === 0 ? 'first' : 'next';
    return nextDraftAt
      ? `Your ${which} weekly email will be drafted on ${friendlyWhen(nextDraftAt, rt.cfg.schedule.timezone)}.`
      : 'No weekly email is planned yet.';
  }
  const subject = `“${c.subject}”`;
  switch (c.status) {
    case 'draft':
    case 'pending_approval':
      return `Waiting for your OK on ${subject}`;
    case 'blocked':
      return `The checks stopped ${subject}`;
    case 'failed':
      return "This week's draft could not be written";
    case 'approved':
      return c.sendAt ? `${subject} goes out on ${friendlyWhen(new Date(c.sendAt), rt.cfg.schedule.timezone)}` : `${subject} is scheduled`;
    case 'sending':
      return `${subject} is going out now`;
    case 'paused':
      return `${subject} is paused`;
    case 'sent':
      return `${subject} has gone out`;
    case 'rejected':
      return `${subject} was not approved`;
    case 'expired':
      return `The time to approve ${subject} ran out`;
    case 'cancelled':
      return `${subject} was cancelled`;
  }
}

function canBeEmailedCount(store: Store): number {
  const row = store.db
    .prepare(
      `SELECT COUNT(*) AS n FROM contacts c JOIN consents k ON k.contact_id = c.id
       WHERE k.status = 'granted' AND c.email_hash NOT IN (SELECT email_hash FROM suppressions)`,
    )
    .get() as Row;
  return Number(row.n ?? 0);
}

/** The one big button. Approvers get actions; viewers get the way to look. */
export function nextAction(rt: Runtime, user: AuthUser, c: Campaign | null, needsReply: number): NextAction {
  const approver = hasRole(user, 'approver');
  const email = c ? `/emails/${c.id}` : '/emails';
  if (!rt.setupComplete && hasRole(user, 'owner')) return { kind: 'finish_setup', label: 'Finish setting up', href: '/setup' };
  if (c && (c.status === 'pending_approval' || (c.status === 'draft' && c.qa.verdict === 'pass'))) {
    return { kind: 'approve', label: approver ? 'Review and approve' : 'See the draft', href: email };
  }
  if (c && c.status === 'blocked') return { kind: 'fix_draft', label: 'See what to fix', href: email };
  if (c && c.status === 'paused') return { kind: 'resume', label: approver ? 'Check and resume' : 'See why it paused', href: email };
  if (needsReply > 0) {
    return { kind: 'reply_inbox', label: needsReply === 1 ? 'Answer 1 reply' : `Answer ${needsReply} replies`, href: '/inbox' };
  }
  if (c && ['approved', 'sending', 'sent'].includes(c.status)) return { kind: 'none', label: 'See this email', href: email };
  // The same test the weekly draft uses: a live feature with a picture we may use.
  const features = approver ? listFeatures(rt.store) : [];
  if (approver && features.every((f) => unsendableReason(f) !== null)) {
    const live = features.some((f) => f.status === 'live');
    return { kind: 'add_features', label: live ? 'Add a picture to a feature' : 'Add your features', href: '/features' };
  }
  if (approver && canBeEmailedCount(rt.store) === 0) return { kind: 'add_contacts', label: 'Add contacts', href: '/contacts/import' };
  if (approver) return { kind: 'draft_now', label: 'Draft now', href: '/emails' };
  return { kind: 'none', label: 'See all emails', href: '/emails' };
}

export function buildThisWeek(rt: Runtime, user: AuthUser, needsReply: number): ThisWeek {
  const now = rt.now();
  const c = currentCampaign(rt.store, now);
  const nextDraft = nextCronRun(rt.cfg.schedule.draftCron, rt.cfg.schedule.timezone, now);
  return {
    emailId: c?.id ?? null,
    headline: headline(rt, c, nextDraft),
    steps: buildSteps(rt, c),
    nextAction: nextAction(rt, user, c, needsReply),
    nextDraftAt: nextDraft ? nextDraft.toISOString() : null,
  };
}
