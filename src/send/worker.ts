import type { Config } from '../config.js';
import type { Store } from '../db/store.js';
import { firstNameOf, renderEmail } from '../email/render.js';
import { clickUrl, unsubscribeUrl } from '../links.js';
import { notifyTeam } from '../notify.js';
import type { Campaign, CampaignStatus, Recipient, Transport, TransportError } from '../types.js';
import { contentHash } from '../util/crypto.js';
import { log } from '../util/log.js';
import { addMinutes, formatLocal, localDay, nextCronRun } from '../util/time.js';
import { footerProblem } from './footer-check.js';
import { bareMessageId, isUnknownUser, toTransportError } from './transport.js';

export interface WorkerDeps {
  store: Store;
  cfg: Config;
  transport: Transport;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  batchSize?: number;
}

export interface TickReport {
  stopped: boolean;
  campaigns: Array<{
    id: number;
    sent: number;
    failed: number;
    skipped: number;
    status: CampaignStatus;
    note: string | null;
  }>;
}

type CampaignReport = TickReport['campaigns'][number];
/** "none": nothing happened, because the recipient was no longer waiting. */
type Outcome = 'sent' | 'failed' | 'skipped' | 'retry' | 'none';
type Step = { kind: 'send'; wave: 1 | 2 } | { kind: 'wait'; note: string };
interface Counts {
  sent: number;
  hardBounces: number;
  complaints: number;
}

const LEASE_KEY = 'send_lease';
const LEASE_MS = 2 * 60_000;
const LEASE_RENEW_MS = 30_000;
const MAX_ATTEMPTS = 3;
const FAILURE_RATE_LIMIT = 0.2;
const FAILURE_MIN_ATTEMPTS = 20;
const DEFAULT_BATCH_SIZE = 50;
const DAY_MS = 86_400_000;
/** Bounces and complaints keep arriving after a campaign's last email; they count for this long. */
const LATE_EVENT_DAYS = 30;
const COMPLAINT_BASELINE_KEY = 'complaint_stop_baseline';

/** Counts at the moment a person resumed a campaign: limits are judged on what happened after it. */
const baselineKey = (campaignId: number): string => `send_baseline:${campaignId}`;
/** Bounce and complaint counts of a finished campaign when its late events last stopped sending. */
const lateReviewKey = (campaignId: number): string => `late_review:${campaignId}`;
/** The local day the campaign's waves were last set for (each sending day has its own probe). */
const sendDayKey = (campaignId: number): string => `send_day:${campaignId}`;

/** Ends the tick: the mail setup is broken, or the database failed around a send. */
class HaltSending extends Error {
  constructor(
    message: string,
    readonly pause: boolean,
  ) {
    super(message);
    this.name = 'HaltSending';
  }
}

/** State shared by everything in one tick. */
interface Tick {
  store: Store;
  cfg: Config;
  transport: Transport;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  batchSize: number;
  intervalMs: number;
  lease: string | null;
  leaseRenewedAt: number;
  attempts: number;
  failures: number;
  sentAny: boolean;
  halted: boolean;
}

/**
 * One pass of the send worker. Under a lease (so two processes never send at once) it first
 * settles sends an earlier pass never recorded and checks finished campaigns for late bounces and
 * complaints. Then it works through the due campaigns one at a time, in id order. Every sending
 * day starts with a probe (WAVE_FIRST_PERCENT of that day's emails), a check after
 * WAVE_GAP_MINUTES, then the rest, within the daily caps; it pauses itself when a limit is crossed.
 */
export async function runSendTick(deps: WorkerDeps): Promise<TickReport> {
  const tick = startTick(deps);
  if (tick.store.sendingStopped().stopped) return { stopped: true, campaigns: [] };
  if (!takeLease(tick)) {
    log.info('send tick skipped: another worker is sending');
    return { stopped: false, campaigns: [] };
  }
  const campaigns: CampaignReport[] = [];
  try {
    await settleClaimed(tick);
    await reviewFinishedCampaigns(tick);
    if (!tick.store.sendingStopped().stopped) {
      for (const campaign of dueCampaigns(tick)) {
        campaigns.push(await runCampaign(tick, campaign));
        if (tick.halted || tick.lease === null || tick.store.sendingStopped().stopped) break;
      }
    }
  } finally {
    releaseLease(tick);
  }
  return { stopped: tick.store.sendingStopped().stopped, campaigns };
}

/** Pauses an approved or sending campaign and tells the team. Returns false if it was in another status. */
export async function pauseCampaign(
  deps: { store: Store; cfg: Config; transport: Transport },
  campaignId: number,
  reason: string,
  actor: string,
): Promise<boolean> {
  const { store, cfg } = deps;
  const why = reason.replace(/\s+/g, ' ').trim().slice(0, 500) || 'Paused';
  const moved = store.transition(campaignId, ['sending', 'approved'], 'paused', { pausedReason: why });
  if (!moved) return false;
  store.audit(actor, 'campaign.pause', campaignId, { reason: why });
  log.warn('campaign paused', { campaignId });
  const campaign = store.getCampaign(campaignId);
  const s = store.campaignStats(campaignId);
  const lines = [
    `Campaign ${campaignId}${campaign ? ` (${campaign.featureId} to ${segmentLabel(cfg, campaign.segment)})` : ''} is paused.`,
    `Reason: ${why}`,
    `So far: ${s.sent} sent, ${s.failed} failed, ${s.skipped} skipped; ${s.hardBounces} hard bounces, ${s.complaints} complaints.`,
    '',
    'Nothing more goes out for this campaign until a person resumes it with a note (admin page or CLI).',
  ];
  if (store.sendingStopped().stopped) {
    lines.push('All sending is stopped as well. Only a person can restart it, with a note.');
  }
  await notifyTeam(deps, `Campaign ${campaignId} paused`, lines.join('\n'));
  return true;
}

/**
 * A person resumes a paused campaign, with a note. It goes back to "sending" (or "approved" if
 * nothing went out yet). The limits are then judged only on what happens after the restart. If
 * the day of its send slot has passed, the next tick moves it to the next send slot.
 */
export function resumeCampaign(deps: { store: Store; cfg: Config }, campaignId: number, note: string, actor: string): boolean {
  const text = note.trim();
  if (!text) throw new Error('A note is required to resume a campaign');
  if (!isPerson(actor)) throw new Error('Only a person can resume a campaign');
  const { store } = deps;
  return store.tx(() => {
    const stats = store.campaignStats(campaignId);
    const to: CampaignStatus = stats.sent + stats.failed + stats.skipped > 0 ? 'sending' : 'approved';
    if (!store.transition(campaignId, ['paused'], to, { pausedReason: null })) return false;
    const baseline: Counts = { sent: stats.sent, hardBounces: stats.hardBounces, complaints: stats.complaints };
    store.setMeta(baselineKey(campaignId), JSON.stringify(baseline));
    store.audit(actor, 'campaign.resume', campaignId, { note: text, status: to });
    return true;
  });
}

/** Today's limit under the warm-up plan (plan 4.7): the n-th sending day may send WARMUP_DAILY_CAPS[n-1]. */
export function dailyCapFor(store: Store, cfg: Config, at: Date): { cap: number; sentThatDay: number; dayNumber: number } {
  const sentThatDay = store.sentOnLocalDay(localDay(at, cfg.schedule.timezone));
  const dayNumber = store.sendingDaysCount() + (sentThatDay > 0 ? 0 : 1);
  const warm = cfg.rules.warmupDailyCaps[dayNumber - 1];
  const cap = warm === undefined ? cfg.rules.dailySendCap : Math.min(warm, cfg.rules.dailySendCap);
  return { cap, sentThatDay, dayNumber };
}

/** Size of a day's first wave: WAVE_FIRST_PERCENT of the day's emails, rounded up, at least one. */
export function firstWaveSize(total: number, percent: number): number {
  if (total <= 0) return 0;
  return Math.min(total, Math.max(1, Math.ceil((total * percent) / 100)));
}

/** Wave 1 of the first sending day: WAVE_FIRST_PERCENT of what that day's cap lets out. */
export function firstDayWave(store: Store, cfg: Config, recipients: number, slot: Date | null): number {
  const cap = slot ? dailyCapFor(store, cfg, slot).cap : cfg.rules.dailySendCap;
  return firstWaveSize(Math.min(recipients, cap), cfg.rules.waveFirstPercent);
}

// ---------------------------------------------------------------------------
// One campaign
// ---------------------------------------------------------------------------

async function runCampaign(tick: Tick, start: Campaign): Promise<CampaignReport> {
  const report: CampaignReport = { id: start.id, sent: 0, failed: 0, skipped: 0, status: start.status, note: null };
  const end = (note: string): CampaignReport => {
    report.status = tick.store.getCampaign(start.id)?.status ?? report.status;
    report.note = note;
    return report;
  };

  const missed = moveMissedSlot(tick, start);
  if (missed) return end(missed);
  // Plan 3.4: send only if the content still has the fingerprint that was approved.
  if (contentHash(start, start.featureId, start.segment) !== start.contentHash) {
    const reason = 'The email content no longer matches the approved version';
    await pauseCampaign(tick, start.id, reason, 'system');
    return end(reason);
  }
  // The law asks for a real postal address and privacy contact in every email.
  const footer = footerProblem(tick.cfg);
  if (footer) {
    await pauseCampaign(tick, start.id, footer, 'system');
    return end(footer);
  }
  if (start.status === 'approved') {
    if (!tick.store.transition(start.id, ['approved'], 'sending')) return end('The campaign changed status before sending started');
    tick.store.audit('system', 'campaign.start_sending', start.id, { queued: tick.store.countQueued(start.id) });
  }

  const attempted = new Set<number>();
  let retrying = 0;
  for (;;) {
    if (!renewLease(tick)) return end('Another worker took over sending');
    const current = tick.store.getCampaign(start.id);
    if (!current || current.status !== 'sending') return end(current ? `The campaign is ${current.status}` : 'The campaign is gone');
    if (tick.store.sendingStopped().stopped) return end('All sending is stopped');

    const limit = await enforceLimits(tick, current);
    if (limit) return end(limit);
    if (tick.store.countQueued(current.id) === 0) {
      await completeCampaign(tick, current);
      return end('Finished');
    }
    const day = dailyCapFor(tick.store, tick.cfg, tick.now());
    const room = day.cap - day.sentThatDay;
    if (room <= 0) {
      noteWaveDone(tick, current.id, 2, true);
      return end(deferToNextDay(tick, current, day.cap));
    }
    const campaign = startDay(tick, current, room);
    const step = nextStep(tick, campaign);
    if (step.kind === 'wait') return end(step.note);
    const batch = nextBatch(tick, campaign.id, step.wave, Math.min(tick.batchSize, room), attempted);
    if (batch.length === 0) return end(`${retrying} waiting to retry after a temporary failure`);

    for (const recipient of batch) {
      if (!keepLease(tick) || !stillSending(tick, campaign.id)) break;
      attempted.add(recipient.contactId);
      let outcome: Outcome;
      try {
        outcome = await sendOne(tick, campaign, recipient);
      } catch (err) {
        if (!(err instanceof HaltSending)) throw err;
        return end(await haltTick(tick, campaign.id, err));
      }
      if (outcome === 'retry') retrying += 1;
      else if (outcome !== 'none') report[outcome] += 1;
      if (failureRateTooHigh(tick)) {
        const reason = `${tick.failures} of ${tick.attempts} send attempts failed in one run, which points to a setup problem. Check the mail settings.`;
        await pauseCampaign(tick, campaign.id, reason, 'system');
        return end(reason);
      }
    }
    noteWaveDone(tick, campaign.id, step.wave);
  }
}

/**
 * For the updates timeline: one `campaign.wave_done` when today's wave has nobody left to send
 * (people waiting to retry still count as queued). Remembered per campaign, so it is written once.
 */
function noteWaveDone(tick: Tick, campaignId: number, wave: 1 | 2, dayEnded = false): void {
  const { store, cfg } = tick;
  // When the daily cap ends the day, wave 2 still holds the people for later days.
  if (!dayEnded && store.countQueued(campaignId, wave) > 0) return;
  const day = localDay(tick.now(), cfg.schedule.timezone);
  const key = `wave_done_${campaignId}`;
  if (store.getMeta(key) === `${day}:${wave}`) return;
  const row = store.db
    .prepare("SELECT COUNT(*) AS n FROM recipients WHERE campaign_id = ? AND wave = ? AND status = 'sent' AND local_day = ?")
    .get(campaignId, wave, day) as { n: number };
  if (Number(row.n) === 0) return;
  store.tx(() => {
    store.setMeta(key, `${day}:${wave}`);
    store.audit('system', 'campaign.wave_done', campaignId, { wave, sent: Number(row.n), day });
  });
}

/**
 * Sending happens only on the local day of the campaign's send slot. A campaign still due from an
 * earlier day (the worker was down, or a person resumed it days later) moves to the next slot.
 */
function moveMissedSlot(tick: Tick, campaign: Campaign): string | null {
  const { store, cfg } = tick;
  const tz = cfg.schedule.timezone;
  const now = tick.now();
  const due = campaign.sendAt === null ? Number.NaN : Date.parse(campaign.sendAt);
  if (Number.isNaN(due) || localDay(new Date(due), tz) >= localDay(now, tz)) return null;
  const next = nextCronRun(cfg.schedule.sendSlotsCron, tz, now) ?? new Date(now.getTime() + DAY_MS);
  store.updateCampaign(campaign.id, { sendAt: next.toISOString() });
  store.audit('system', 'campaign.slot_missed', campaign.id, { missed: campaign.sendAt, continuesAt: next.toISOString() });
  return `The send slot of ${formatLocal(new Date(due), tz)} has passed; sending continues ${formatLocal(next, tz)}`;
}

/**
 * Plan 4.7 on every sending day, not only the first: the first `probe` queued recipients (most
 * recently active first) become today's wave 1, WAVE_FIRST_PERCENT of what today can send; the
 * rest wait in wave 2 for the check.
 */
function startDay(tick: Tick, campaign: Campaign, room: number): Campaign {
  const { store, cfg } = tick;
  const day = localDay(tick.now(), cfg.schedule.timezone);
  if (store.getMeta(sendDayKey(campaign.id)) === day) return campaign;
  const queued = store.countQueued(campaign.id);
  const probe = firstWaveSize(Math.min(room, queued), cfg.rules.waveFirstPercent);
  store.tx(() => {
    store.assignDayWaves(campaign.id, probe);
    store.updateCampaign(campaign.id, { nextWaveAt: null });
    store.setMeta(sendDayKey(campaign.id), day);
    store.audit('system', 'campaign.day_start', campaign.id, { day, wave1: probe, queued, room });
  });
  return store.requireCampaign(campaign.id);
}

/** Which wave to send now, or why to wait. Today's wave 2 starts WAVE_GAP_MINUTES after today's wave 1. */
function nextStep(tick: Tick, campaign: Campaign): Step {
  const { store, cfg } = tick;
  if (store.countQueued(campaign.id, 1) > 0) return { kind: 'send', wave: 1 };
  const now = tick.now();
  const tz = cfg.schedule.timezone;
  if (campaign.nextWaveAt === null) {
    const at = addMinutes(now, cfg.rules.waveGapMinutes);
    store.updateCampaign(campaign.id, { nextWaveAt: at.toISOString() });
    store.audit('system', 'campaign.wave1_done', campaign.id, { nextWaveAt: at.toISOString() });
    if (at.getTime() > now.getTime()) return { kind: 'wait', note: `Wave 1 done; wave 2 follows the check at ${formatLocal(at, tz)}` };
    return { kind: 'send', wave: 2 };
  }
  const at = Date.parse(campaign.nextWaveAt);
  if (at > now.getTime()) return { kind: 'wait', note: `Wave 2 follows the check at ${formatLocal(new Date(at), tz)}` };
  return { kind: 'send', wave: 2 };
}

function nextBatch(tick: Tick, campaignId: number, wave: 1 | 2, limit: number, attempted: ReadonlySet<number>): Recipient[] {
  if (limit <= 0) return [];
  // Anyone already tried in this tick waits for the next tick, so a temporary failure is not retried at once.
  return tick.store
    .queuedRecipients(campaignId, wave, limit + attempted.size)
    .filter((r) => !attempted.has(r.contactId))
    .slice(0, limit);
}

async function sendOne(tick: Tick, campaign: Campaign, r: Recipient): Promise<Outcome> {
  const { store, cfg } = tick;
  const skip = skipReason(store, r);
  if (skip) {
    store.markSkipped(campaign.id, r.contactId, skip);
    return 'skipped';
  }
  const email = renderEmail(
    { ...campaign, campaignId: campaign.id },
    cfg,
    { contactId: r.contactId, email: r.email, firstName: firstNameOf(r.firstName), consentAt: r.consentAt },
    { unsubscribeUrl: unsubscribeUrl(cfg, r), clickUrl: clickUrl(cfg, campaign.id, r.contactId) },
  );
  await throttle(tick);
  // Committed before the mail server sees the email: if its result is never recorded, the claim
  // stays, and the next tick counts the email as sent instead of sending it again.
  if (!claim(tick, campaign.id, r.contactId)) return 'none';
  let messageId: string;
  try {
    const result = await tick.transport.send({
      from: cfg.mail.from,
      to: r.email,
      replyTo: cfg.mail.replyTo,
      subject: email.subject,
      html: email.html,
      text: email.text,
      headers: email.headers,
    });
    messageId = bareMessageId(result.messageId);
  } catch (err) {
    const error = toTransportError(err);
    if (error.setup) {
      release(tick, campaign.id, r.contactId);
      throw new HaltSending(setupReason(error), true);
    }
    tick.attempts += 1;
    tick.failures += 1;
    return recordFailure(tick, campaign, r, error);
  }
  tick.attempts += 1;
  try {
    store.markSent(campaign.id, r.contactId, messageId, localDay(tick.now(), cfg.schedule.timezone));
  } catch (err) {
    log.error('email sent but not recorded', { campaignId: campaign.id, contactId: r.contactId, error: errorText(err) });
    throw new HaltSending(
      'An email was accepted by the mail server but the database could not record it, so sending stopped. That person counts as sent and will not be emailed again.',
      true,
    );
  }
  return 'sent';
}

/** Claims the recipient. A database error ends the tick before anything is sent. */
function claim(tick: Tick, campaignId: number, contactId: number): boolean {
  try {
    return tick.store.claimRecipient(campaignId, contactId, tick.now().toISOString());
  } catch (err) {
    log.error('recipient not claimed', { campaignId, contactId, error: errorText(err) });
    throw new HaltSending('The database could not be written before a send, so nothing more was sent in this run.', false);
  }
}

function release(tick: Tick, campaignId: number, contactId: number): void {
  try {
    tick.store.releaseClaim(campaignId, contactId);
  } catch (err) {
    // The claim stays, so the next tick counts this person as possibly sent: never emailed twice.
    log.error('claim not released', { campaignId, contactId, error: errorText(err) });
  }
}

/** A sign-in, connection or sender problem is ours, not the recipient's: pause, mark nobody as failed. */
function setupReason(error: TransportError): string {
  const code = error.responseCode !== null ? `SMTP ${error.responseCode}` : 'no SMTP reply';
  return `The mail server refused our sign-in, connection or sender address (${code}: ${error.message}). Nobody was marked as failed. Check SMTP_URL and MAIL_FROM, then resume the campaign.`;
}

/** Ends the tick, and pauses the campaign when a person has to look (pausing may fail if the database is down). */
async function haltTick(tick: Tick, campaignId: number, halt: HaltSending): Promise<string> {
  tick.halted = true;
  if (!halt.pause) return halt.message;
  try {
    await pauseCampaign(tick, campaignId, halt.message, 'system');
  } catch (err) {
    log.error('campaign not paused', { campaignId, error: errorText(err) });
  }
  return halt.message;
}

/** Checked right before each send: the "do not email" list and the consent record. */
function skipReason(store: Store, r: Recipient): string | null {
  if (store.isSuppressed(r.email)) return 'On the "do not email" list';
  if (store.getConsent(r.contactId)?.status !== 'granted') return 'Consent is no longer granted';
  return null;
}

function recordFailure(tick: Tick, campaign: Campaign, r: Recipient, error: TransportError): Outcome {
  const { store } = tick;
  const detail = error.responseCode !== null ? `SMTP ${error.responseCode}` : 'transport error';
  const result = store.markFailed(campaign.id, r.contactId, error.message || detail, {
    permanent: error.permanent,
    maxAttempts: MAX_ATTEMPTS,
  });
  if (isUnknownUser(error)) {
    store.tx(() => {
      store.suppress({ email: r.email }, 'hard_bounce', detail, 'smtp');
      store.addEvent({ campaignId: campaign.id, contactId: r.contactId, email: r.email, type: 'hard_bounce', detail });
    });
  }
  log.warn('send failed', {
    campaignId: campaign.id,
    contactId: r.contactId,
    responseCode: error.responseCode,
    permanent: error.permanent,
    result,
  });
  return result === 'failed' ? 'failed' : 'retry';
}

async function completeCampaign(tick: Tick, campaign: Campaign): Promise<void> {
  const { store, cfg } = tick;
  if (!store.transition(campaign.id, ['sending'], 'sent', { sentAt: tick.now().toISOString() })) return;
  const s = store.campaignStats(campaign.id);
  store.audit('system', 'campaign.sent', campaign.id, {
    sent: s.sent,
    failed: s.failed,
    skipped: s.skipped,
    hardBounces: s.hardBounces,
    complaints: s.complaints,
  });
  // The resume baseline stays: late bounces and complaints are judged against it (reviewFinishedCampaigns).
  store.deleteMeta(sendDayKey(campaign.id));
  log.info('campaign sent', { campaignId: campaign.id, sent: s.sent, failed: s.failed, skipped: s.skipped });
  const text = [
    `Campaign ${campaign.id} has finished sending.`,
    '',
    `Subject: ${campaign.subject}`,
    `Feature: ${campaign.featureId}`,
    `Audience: ${segmentLabel(cfg, campaign.segment)}`,
    `Sent: ${s.sent}`,
    `Failed: ${s.failed}`,
    `Skipped (unsubscribed, bounced or consent withdrawn since approval): ${s.skipped}`,
    `Hard bounces so far: ${s.hardBounces}`,
    `Complaints so far: ${s.complaints}`,
    `Unsubscribes so far: ${s.unsubscribes}`,
    `Clicks so far: ${s.clicks} (${s.uniqueClicks} people)`,
    '',
    'Bounces and complaints can still arrive over the next few days; they are still checked against the limits, and the Monday report has the final numbers.',
  ].join('\n');
  await notifyTeam(tick, `Campaign ${campaign.id} sent: ${s.sent} emails`, text);
}

/** The daily cap is used up: continue at the first send slot on a later local day. */
function deferToNextDay(tick: Tick, campaign: Campaign, cap: number): string {
  const { store, cfg } = tick;
  const tz = cfg.schedule.timezone;
  const now = tick.now();
  const at = firstSlotAfterToday(cfg, now) ?? new Date(now.getTime() + DAY_MS);
  store.updateCampaign(campaign.id, { sendAt: at.toISOString() });
  store.audit('system', 'campaign.daily_cap', campaign.id, { cap, day: localDay(now, tz), continuesAt: at.toISOString() });
  return `Daily limit of ${cap} reached; sending continues ${formatLocal(at, tz)}`;
}

/** The first send slot on a later local day than `now`'s, however many slots a day has. */
function firstSlotAfterToday(cfg: Config, now: Date): Date | null {
  const tz = cfg.schedule.timezone;
  const midnight = nextCronRun('0 0 * * *', tz, now);
  // Cron times are whole seconds: start one second before midnight, so a slot at 00:00 counts.
  return midnight ? nextCronRun(cfg.schedule.sendSlotsCron, tz, new Date(midnight.getTime() - 1000)) : null;
}

// ---------------------------------------------------------------------------
// Safety limits (plan 8.2 and 8.3)
// ---------------------------------------------------------------------------

/** Pauses the campaign (and stops all sending for complaints) when a limit is crossed. */
async function enforceLimits(tick: Tick, campaign: Campaign): Promise<string | null> {
  const { store, cfg } = tick;
  const rules = cfg.rules;
  const stats = store.campaignStats(campaign.id);
  const base = readCounts(store.getMeta(baselineKey(campaign.id)));
  const sent = stats.sent - base.sent;
  const complaints = stats.complaints - base.complaints;
  const bounces = stats.hardBounces - base.hardBounces;

  if (sent > 0 && complaints / sent >= rules.complaintPauseRate) {
    const reason = `Complaints reached ${percent(complaints / sent, 2)} of emails sent (${complaints} of ${sent}); the limit is ${percent(rules.complaintPauseRate, 2)}`;
    await stopAllSending(tick, reason, { campaignId: campaign.id, complaints: true });
    return reason;
  }
  if (sent > 0 && bounces / sent >= rules.hardBouncePauseRate) {
    const reason = `Hard bounces reached ${percent(bounces / sent, 1)} of emails sent (${bounces} of ${sent}); the limit is ${percent(rules.hardBouncePauseRate, 1)}`;
    await pauseCampaign(tick, campaign.id, reason, 'system');
    return reason;
  }
  const account = accountComplaints(tick);
  if (account) {
    await stopAllSending(tick, account, { campaignId: campaign.id, complaints: true });
    return account;
  }
  return null;
}

/**
 * Complaints over the last 30 days, across all campaigns. After a stop, only a complaint from a
 * new person since the stop can stop sending again, so a person's restart is not undone by the
 * complaints they already reviewed, however the 30-day window moves.
 */
function accountComplaints(tick: Tick): string | null {
  const { store, cfg } = tick;
  const stats = store.complaintStats30d(tick.now());
  if (stats.sent === 0 || stats.complaints / stats.sent < cfg.rules.complaintPauseRate) return null;
  const stoppedAt = readStopTime(store.getMeta(COMPLAINT_BASELINE_KEY));
  if (stoppedAt !== null && store.newComplaintsSince(stoppedAt) === 0) return null;
  return `Complaints over the last 30 days reached ${percent(stats.complaints / stats.sent, 2)} (${stats.complaints} of ${stats.sent} sent); the limit is ${percent(cfg.rules.complaintPauseRate, 2)}`;
}

/**
 * Plan 8.2 after the last email: bounces and complaints keep arriving for days. When a finished
 * or cancelled campaign crosses a limit late, all sending stops until a person has looked; only
 * new bounces or complaints for that campaign can stop it again.
 */
async function reviewFinishedCampaigns(tick: Tick): Promise<void> {
  const { store } = tick;
  const since = new Date(tick.now().getTime() - LATE_EVENT_DAYS * DAY_MS).toISOString();
  for (const campaign of store.recentlyFinishedCampaigns(since)) {
    const late = lateLimit(tick, campaign);
    if (!late) continue;
    const s = store.campaignStats(campaign.id);
    store.setMeta(lateReviewKey(campaign.id), JSON.stringify({ sent: s.sent, hardBounces: s.hardBounces, complaints: s.complaints }));
    store.audit('system', 'campaign.late_limit', campaign.id, { reason: late.reason });
    await stopAllSending(tick, late.reason, { campaignId: null, complaints: late.complaints });
    return;
  }
}

function lateLimit(tick: Tick, campaign: Campaign): { reason: string; complaints: boolean } | null {
  const { store, cfg } = tick;
  const rules = cfg.rules;
  const stats = store.campaignStats(campaign.id);
  const base = readCounts(store.getMeta(baselineKey(campaign.id)));
  const reviewed = readCounts(store.getMeta(lateReviewKey(campaign.id)));
  const sent = stats.sent - base.sent;
  if (sent <= 0) return null;
  const complaints = stats.complaints - base.complaints;
  const bounces = stats.hardBounces - base.hardBounces;
  // Plain words: this reason is shown to the owner in the app's banner and timeline.
  const what = `Weekly email ${campaign.id}, after its last email`;
  if (stats.complaints > reviewed.complaints && complaints / sent >= rules.complaintPauseRate) {
    const reason = `${what}: complaints reached ${percent(complaints / sent, 2)} of emails sent (${complaints} of ${sent}); the limit is ${percent(rules.complaintPauseRate, 2)}`;
    return { reason, complaints: true };
  }
  if (stats.hardBounces > reviewed.hardBounces && bounces / sent >= rules.hardBouncePauseRate) {
    const reason = `${what}: hard bounces reached ${percent(bounces / sent, 1)} of emails sent (${bounces} of ${sent}); the limit is ${percent(rules.hardBouncePauseRate, 1)}`;
    return { reason, complaints: false };
  }
  return null;
}

/**
 * Stops all sending until a person restarts it (plan 8.3), and tells the team. A stop for
 * complaints records its time: the complaints up to then are the ones the person reviews.
 */
async function stopAllSending(tick: Tick, reason: string, opts: { campaignId: number | null; complaints: boolean }): Promise<void> {
  const { store } = tick;
  if (opts.complaints) store.setMeta(COMPLAINT_BASELINE_KEY, JSON.stringify({ at: tick.now().toISOString() }));
  store.stopAllSending(reason, 'system');
  log.error('all sending stopped', { campaignId: opts.campaignId });
  if (opts.campaignId !== null) {
    await pauseCampaign(tick, opts.campaignId, reason, 'system');
    return;
  }
  const text = [
    'All sending is stopped.',
    `Reason: ${reason}`,
    '',
    'Nothing goes out until a person has checked the bounces or complaints and restarts sending with a note (admin page, or "outreach resume-all --note ...").',
  ].join('\n');
  await notifyTeam(tick, 'All sending stopped', text);
}

/**
 * Recipients still claimed from an earlier tick: the email went to the mail server (or was about
 * to) but its result was never recorded, because the process stopped or the database failed.
 * They count as sent, so nobody is emailed twice, and the team is told.
 */
async function settleClaimed(tick: Tick): Promise<void> {
  const { store, cfg } = tick;
  const tz = cfg.schedule.timezone;
  const campaignIds = new Set<number>();
  let settled = 0;
  for (const r of store.claimedRecipients()) {
    const claimedAt = r.claimedAt === null ? Number.NaN : Date.parse(r.claimedAt);
    const day = localDay(Number.isNaN(claimedAt) ? tick.now() : new Date(claimedAt), tz);
    if (!store.markPossiblySent(r.campaignId, r.contactId, day)) continue;
    store.audit('system', 'recipient.possibly_sent', r.campaignId, { contactId: r.contactId, claimedAt: r.claimedAt });
    campaignIds.add(r.campaignId);
    settled += 1;
  }
  if (settled === 0) return;
  const ids = [...campaignIds];
  log.warn('unconfirmed sends counted as sent', { recipients: settled, campaigns: ids });
  const text = [
    `${settled} email(s) of campaign(s) ${ids.join(', ')} were handed to the mail server, but the result was never recorded (the worker stopped or the database failed during the send).`,
    'They now count as sent, so nobody gets the email twice. The mail provider\'s sending log shows whether they went out.',
  ].join('\n');
  await notifyTeam(tick, `${settled} send(s) not confirmed`, text);
}

function failureRateTooHigh(tick: Tick): boolean {
  return tick.attempts >= FAILURE_MIN_ATTEMPTS && tick.failures / tick.attempts > FAILURE_RATE_LIMIT;
}

function stillSending(tick: Tick, campaignId: number): boolean {
  return !tick.store.sendingStopped().stopped && tick.store.getCampaign(campaignId)?.status === 'sending';
}

// ---------------------------------------------------------------------------
// The lease: one worker process sends at a time
// ---------------------------------------------------------------------------

function takeLease(tick: Tick): boolean {
  const now = tick.now().getTime();
  const value = new Date(now + LEASE_MS).toISOString();
  try {
    const taken = tick.store.tx(() => {
      const held = tick.store.getMeta(LEASE_KEY);
      if (held !== null && Date.parse(held) > now) return false;
      tick.store.setMeta(LEASE_KEY, value);
      return true;
    });
    if (taken) {
      tick.lease = value;
      tick.leaseRenewedAt = now;
    }
    return taken;
  } catch (err) {
    log.warn('send lease not taken', { error: err instanceof Error ? err.message : 'unknown' });
    return false;
  }
}

/** Extends our lease. Returns false (and gives up) if it is no longer ours. */
function renewLease(tick: Tick): boolean {
  const held = tick.lease;
  if (held === null) return false;
  const now = tick.now().getTime();
  const value = new Date(now + LEASE_MS).toISOString();
  try {
    const renewed = tick.store.tx(() => {
      if (tick.store.getMeta(LEASE_KEY) !== held) return false;
      tick.store.setMeta(LEASE_KEY, value);
      return true;
    });
    tick.lease = renewed ? value : null;
    if (renewed) tick.leaseRenewedAt = now;
  } catch (err) {
    log.warn('send lease not renewed', { error: err instanceof Error ? err.message : 'unknown' });
    tick.lease = null;
  }
  return tick.lease !== null;
}

/** Renews within a batch when sends are slow, so the lease can never run out mid-batch. */
function keepLease(tick: Tick): boolean {
  if (tick.lease === null) return false;
  if (tick.now().getTime() - tick.leaseRenewedAt < LEASE_RENEW_MS) return true;
  return renewLease(tick);
}

function releaseLease(tick: Tick): void {
  const held = tick.lease;
  tick.lease = null;
  if (held === null) return;
  try {
    tick.store.tx(() => {
      if (tick.store.getMeta(LEASE_KEY) === held) tick.store.deleteMeta(LEASE_KEY);
    });
  } catch {
    // The lease simply runs out after two minutes.
  }
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function startTick(deps: WorkerDeps): Tick {
  return {
    store: deps.store,
    cfg: deps.cfg,
    transport: deps.transport,
    now: deps.now ?? (() => new Date()),
    sleep: deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))),
    batchSize: Math.max(1, Math.floor(deps.batchSize ?? DEFAULT_BATCH_SIZE)),
    intervalMs: Math.ceil(1000 / Math.max(1, deps.cfg.rules.sendRatePerSecond)),
    lease: null,
    leaseRenewedAt: 0,
    attempts: 0,
    failures: 0,
    sentAny: false,
    halted: false,
  };
}

function dueCampaigns(tick: Tick): Campaign[] {
  const now = tick.now().getTime();
  return tick.store
    .listCampaigns({ status: ['approved', 'sending'], limit: 500 })
    .filter((c) => c.sendAt !== null && Date.parse(c.sendAt) <= now)
    .sort((a, b) => a.id - b.id);
}

/** Keeps to SEND_RATE_PER_SECOND: waits between send attempts. */
async function throttle(tick: Tick): Promise<void> {
  if (tick.sentAny) await tick.sleep(tick.intervalMs);
  tick.sentAny = true;
}

function isPerson(actor: string): boolean {
  const a = actor.trim().toLowerCase();
  return a !== '' && !/^(system|worker|scheduler|mcp)\b/.test(a);
}

function segmentLabel(cfg: Config, segment: string): string {
  return cfg.segments.find((s) => s.id === segment)?.label ?? segment;
}

function percent(rate: number, digits: number): string {
  return `${(rate * 100).toFixed(digits)}%`;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message.slice(0, 200) : 'unknown';
}

function readCounts(raw: string | null): Counts {
  const value = parseRecord(raw);
  return { sent: count(value?.sent), hardBounces: count(value?.hardBounces), complaints: count(value?.complaints) };
}

/** When the last complaint stop happened (ISO), from its meta record. */
function readStopTime(raw: string | null): string | null {
  const value = parseRecord(raw);
  const at = typeof value?.at === 'string' ? Date.parse(value.at) : Number.NaN;
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

function parseRecord(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function count(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
}
