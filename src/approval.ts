import type { Config } from './config.js';
import type { Store } from './db/store.js';
import { escapeHtml, firstNameOf, renderEmail, sampleRecipient } from './email/render.js';
import { previewLinks } from './links.js';
import { toTransportError } from './send/transport.js';
import { dailyCapFor, firstDayWave } from './send/worker.js';
import type { Campaign, Transport } from './types.js';
import { contentHash, emailHash, signToken, verifyToken } from './util/crypto.js';
import { log } from './util/log.js';
import { addHours, formatLocal, nextCronRun } from './util/time.js';

export { firstWaveSize } from './send/worker.js';

export type ApprovalErrorCode = 'not_found' | 'not_pending' | 'expired' | 'changed' | 'no_recipients' | 'qa_not_passed';

const ERROR_MESSAGES: Record<ApprovalErrorCode, string> = {
  not_found: 'That campaign does not exist.',
  not_pending: 'That campaign is not waiting for approval.',
  expired: 'The approval request expired. Ask for a fresh approval.',
  changed: 'The email changed after this link was made. Review the new version.',
  no_recipients: 'Nobody in this group can be emailed right now, so nothing was approved.',
  qa_not_passed: 'Only an email that passed the QA check can be approved.',
};

export class ApprovalError extends Error {
  constructor(
    readonly code: ApprovalErrorCode,
    message: string = ERROR_MESSAGES[code],
  ) {
    super(message);
    this.name = 'ApprovalError';
  }
}

export type VerifiedApproval =
  | { ok: true; campaign: Campaign; approver: string }
  | { ok: false; reason: 'invalid' | 'not_found' | 'expired' | 'changed' | 'not_pending' };

const PREFIX_LENGTH = 16;

/** The first 16 characters of the content hash: what approval links, the CLI and the admin page show and check. */
export function fingerprintOf(campaign: Campaign): string {
  return campaign.contentHash.slice(0, PREFIX_LENGTH);
}

/**
 * When a draft stops being approvable: APPROVAL_TTL_HOURS after its last QA check (or its creation),
 * because the page it was written from may have changed since (plan 8.2).
 */
export function draftExpiresAt(cfg: Config, campaign: Campaign): Date {
  const checked = Date.parse(campaign.qa.checkedAt || campaign.createdAt);
  return addHours(new Date(Number.isNaN(checked) ? 0 : checked), cfg.rules.approvalTtlHours);
}

function staleDraftError(cfg: Config): ApprovalError {
  return new ApprovalError(
    'expired',
    `This draft was last checked more than ${cfg.rules.approvalTtlHours} hours ago, so it expired: the page it was written from may have changed. Draft it again.`,
  );
}

/**
 * Link for one approver: `/approve/<token>`. The token names the campaign, the first 16 characters
 * of its content hash and of the approver's address hash, and it expires with the campaign.
 * The link opens a page; only the button on that page approves.
 */
export function approvalUrl(cfg: Config, campaign: Campaign, approverEmail: string, now: Date = new Date()): string {
  const expires = campaign.expiresAt ? Date.parse(campaign.expiresAt) : addHours(now, cfg.rules.approvalTtlHours).getTime();
  const ttlSeconds = Number.isNaN(expires) ? 0 : Math.max(0, Math.floor((expires - now.getTime()) / 1000));
  const token = signToken(
    cfg.tokenSecret,
    'approve',
    {
      m: campaign.id,
      h: fingerprintOf(campaign),
      a: emailHash(approverEmail).slice(0, PREFIX_LENGTH),
    },
    { ttlSeconds, now: now.getTime() },
  );
  return `${cfg.web.publicBaseUrl}/approve/${token}`;
}

/**
 * Moves a QA-passed draft to "pending approval" (expiring after APPROVAL_TTL_HOURS) and emails
 * each approver a preview with their own link. Asking again for a pending campaign resends the
 * links and keeps the original expiry.
 */
export async function requestApproval(
  deps: { store: Store; cfg: Config; transport: Transport; now?: Date },
  campaignId: number,
  actor: string,
): Promise<{ sentTo: string[]; expiresAt: string; recipients: number }> {
  const { store, cfg } = deps;
  const now = deps.now ?? new Date();
  const { campaign, resend } = openForApproval(store, cfg, campaignId, now);
  const expiresAt = campaign.expiresAt ?? addHours(now, cfg.rules.approvalTtlHours).toISOString();
  const recipients = store.eligibleRecipients(campaign.segment, {
    minDaysBetweenEmails: cfg.rules.minDaysBetweenEmails,
    now,
  }).length;
  const startsAt = nextCronRun(cfg.schedule.sendSlotsCron, cfg.schedule.timezone, now);

  const sentTo: string[] = [];
  for (const approver of cfg.people.approvers) {
    const url = approvalUrl(cfg, campaign, approver, now);
    const text = approvalText(store, cfg, campaign, { recipients, startsAt, expiresAt, url });
    try {
      await deps.transport.send({
        from: cfg.mail.from,
        to: approver,
        replyTo: null,
        subject: `[Approve?] ${campaign.subject}`.replace(/[\r\n]+/g, ' ').trim(),
        html: approvalHtml(text, url),
        text,
        headers: {},
      });
      sentTo.push(approver);
    } catch (err) {
      const e = toTransportError(err);
      log.error('approval email not sent', { campaignId, responseCode: e.responseCode, permanent: e.permanent });
    }
  }

  store.audit(actor, 'campaign.request_approval', campaign.id, {
    resend,
    expiresAt,
    recipients,
    sentTo,
    failed: cfg.people.approvers.length - sentTo.length,
  });
  log.info('approval requested', { campaignId, resend, approvers: sentTo.length, recipients });
  return { sentTo, expiresAt, recipients };
}

/** Checks an approval link. Any change to the email, the campaign status or the approver list voids it. */
export function verifyApprovalToken(deps: { store: Store; cfg: Config }, token: string, now: Date = new Date()): VerifiedApproval {
  const { store, cfg } = deps;
  // Signature and purpose only; the expiry is checked below so it can be reported as "expired".
  const payload = verifyToken(cfg.tokenSecret, 'approve', token, 0);
  const campaignId = payload?.m;
  const hashPrefix = payload?.h;
  const approverPrefix = payload?.a;
  if (
    !payload ||
    typeof campaignId !== 'number' ||
    !Number.isSafeInteger(campaignId) ||
    typeof hashPrefix !== 'string' ||
    hashPrefix.length !== PREFIX_LENGTH ||
    typeof approverPrefix !== 'string' ||
    approverPrefix.length !== PREFIX_LENGTH
  ) {
    return { ok: false, reason: 'invalid' };
  }
  const approver = cfg.people.approvers.find((a) => emailHash(a).slice(0, PREFIX_LENGTH) === approverPrefix);
  if (!approver) return { ok: false, reason: 'invalid' };
  const campaign = store.getCampaign(campaignId);
  if (!campaign) return { ok: false, reason: 'not_found' };
  if (!campaign.contentHash.startsWith(hashPrefix)) return { ok: false, reason: 'changed' };
  if (campaign.status === 'expired') return { ok: false, reason: 'expired' };
  if (campaign.status !== 'pending_approval') return { ok: false, reason: 'not_pending' };
  const tokenExpired = typeof payload.x === 'number' && payload.x * 1000 <= now.getTime();
  if (tokenExpired || isPast(campaign.expiresAt, now)) return { ok: false, reason: 'expired' };
  return { ok: true, campaign, approver };
}

/**
 * Approves a QA-passed draft or pending campaign. In one transaction it re-checks the status,
 * expiry (of the request, or of a draft checked more than APPROVAL_TTL_HOURS ago) and content hash,
 * locks the recipients (most recently active first; wave 1 is the first sending day's
 * WAVE_FIRST_PERCENT%) and schedules the next send slot.
 */
export function approveCampaign(
  deps: { store: Store; cfg: Config; now?: Date },
  campaignId: number,
  by: string,
  opts: { expectedHash?: string; note?: string } = {},
): { sendAt: string; recipients: number; wave1: number } {
  const { store, cfg } = deps;
  const now = deps.now ?? new Date();
  const who = by.trim();
  if (!who) throw new Error('Say who is approving');

  type Outcome = { expired: 'draft' | 'pending_approval' } | { expired: false; sendAt: string; recipients: number; wave1: number };
  const outcome = store.tx((): Outcome => {
    const campaign = store.getCampaign(campaignId);
    if (!campaign) throw new ApprovalError('not_found');
    if (campaign.status !== 'draft' && campaign.status !== 'pending_approval') throw new ApprovalError('not_pending');
    if (campaign.qa.verdict !== 'pass') throw new ApprovalError('qa_not_passed');
    if (campaign.status === 'pending_approval' && isPast(campaign.expiresAt, now)) return { expired: 'pending_approval' };
    if (campaign.status === 'draft' && draftExpiresAt(cfg, campaign) <= now) return { expired: 'draft' };
    if (!hashMatches(campaign, opts.expectedHash)) throw new ApprovalError('changed');

    const people = store.eligibleRecipients(campaign.segment, { minDaysBetweenEmails: cfg.rules.minDaysBetweenEmails, now });
    if (people.length === 0) throw new ApprovalError('no_recipients');
    const slot = nextCronRun(cfg.schedule.sendSlotsCron, cfg.schedule.timezone, now);
    if (!slot) throw new Error('SEND_SLOTS_CRON has no upcoming time');
    const wave1 = firstDayWave(store, cfg, people.length, slot);
    store.insertRecipients(
      campaign.id,
      people.map((p, i) => ({
        contactId: p.contactId,
        email: p.email,
        firstName: firstNameOf(p.name),
        consentAt: p.consentAt,
        wave: i < wave1 ? 1 : 2,
      })),
    );
    const sendAt = slot.toISOString();
    const note = opts.note?.trim() || null;
    const moved = store.transition(campaign.id, [campaign.status], 'approved', {
      approvedAt: now.toISOString(),
      approvedBy: who,
      sendAt,
      decisionNote: note,
    });
    if (!moved) throw new ApprovalError('not_pending');
    store.audit(who, 'campaign.approve', campaign.id, {
      contentHash: campaign.contentHash,
      recipients: people.length,
      waves: [wave1, people.length - wave1],
      sendAt,
      note,
    });
    return { expired: false, sendAt, recipients: people.length, wave1 };
  });

  if (outcome.expired) {
    expire(store, campaignId, now, outcome.expired);
    throw outcome.expired === 'draft' ? staleDraftError(cfg) : new ApprovalError('expired');
  }
  log.info('campaign approved', { campaignId, recipients: outcome.recipients, wave1: outcome.wave1, sendAt: outcome.sendAt });
  return { sendAt: outcome.sendAt, recipients: outcome.recipients, wave1: outcome.wave1 };
}

/** Rejects a draft or pending campaign, keeping the reviewer's note. */
export function rejectCampaign(deps: { store: Store; cfg: Config; now?: Date }, campaignId: number, by: string, note: string): void {
  const { store } = deps;
  if (!store.getCampaign(campaignId)) throw new ApprovalError('not_found');
  const text = note.trim();
  const moved = store.transition(campaignId, ['pending_approval', 'draft'], 'rejected', { decisionNote: text || null });
  if (!moved) throw new ApprovalError('not_pending');
  store.audit(by, 'campaign.reject', campaignId, { note: text });
  log.info('campaign rejected', { campaignId });
}

/** Expires every pending approval whose time is up, and every draft checked too long ago. Returns how many expired. */
export function expireStaleApprovals(deps: { store: Store; cfg: Config; now?: Date }): number {
  const now = deps.now ?? new Date();
  let count = 0;
  for (const campaign of deps.store.listCampaigns({ status: ['pending_approval'], limit: 500 })) {
    if (isPast(campaign.expiresAt, now) && expire(deps.store, campaign.id, now, 'pending_approval')) count += 1;
  }
  for (const campaign of deps.store.listCampaigns({ status: ['draft'], limit: 500 })) {
    if (draftExpiresAt(deps.cfg, campaign) <= now && expire(deps.store, campaign.id, now, 'draft')) count += 1;
  }
  return count;
}

function openForApproval(store: Store, cfg: Config, campaignId: number, now: Date): { campaign: Campaign; resend: boolean } {
  const current = store.getCampaign(campaignId);
  if (!current) throw new ApprovalError('not_found');
  if (current.status === 'blocked') throw new ApprovalError('qa_not_passed');
  if (current.status !== 'draft' && current.status !== 'pending_approval') throw new ApprovalError('not_pending');
  if (current.qa.verdict !== 'pass') throw new ApprovalError('qa_not_passed');

  if (current.status === 'pending_approval') {
    if (isPast(current.expiresAt, now)) {
      expire(store, current.id, now, 'pending_approval');
      throw new ApprovalError('expired');
    }
    if (!current.expiresAt) {
      store.updateCampaign(current.id, { expiresAt: addHours(now, cfg.rules.approvalTtlHours).toISOString() });
    }
    return { campaign: store.requireCampaign(current.id), resend: true };
  }

  if (draftExpiresAt(cfg, current) <= now) {
    expire(store, current.id, now, 'draft');
    throw staleDraftError(cfg);
  }
  const moved = store.transition(current.id, ['draft'], 'pending_approval', {
    approvalRequestedAt: now.toISOString(),
    expiresAt: addHours(now, cfg.rules.approvalTtlHours).toISOString(),
  });
  if (!moved) throw new ApprovalError('not_pending');
  return { campaign: store.requireCampaign(current.id), resend: false };
}

function expire(store: Store, campaignId: number, now: Date, from: 'draft' | 'pending_approval'): boolean {
  const moved = store.transition(campaignId, [from], 'expired');
  if (moved) {
    store.audit('system', 'campaign.expire', campaignId, { at: now.toISOString(), from });
    log.info(from === 'draft' ? 'draft expired' : 'approval expired', { campaignId });
  }
  return moved;
}

/** True when the time has passed. An unreadable time counts as passed. */
function isPast(iso: string | null, now: Date): boolean {
  return iso !== null && !(Date.parse(iso) > now.getTime());
}

function hashMatches(campaign: Campaign, expected: string | undefined): boolean {
  if (contentHash(campaign, campaign.featureId, campaign.segment) !== campaign.contentHash) return false;
  if (expected === undefined) return true;
  const value = expected.trim().toLowerCase();
  return value.length >= PREFIX_LENGTH && campaign.contentHash.startsWith(value);
}

function percent(rate: number): string {
  return `${Number((rate * 100).toFixed(2))}%`;
}

function approvalText(
  store: Store,
  cfg: Config,
  campaign: Campaign,
  info: { recipients: number; startsAt: Date | null; expiresAt: string; url: string },
): string {
  return [
    `A feature email for ${cfg.platform.name} is ready for your approval.`,
    '',
    ...planLines(store, cfg, campaign, info.recipients, info.startsAt),
    '',
    'Review it and approve or reject here:',
    info.url,
    `Nothing is sent until you press Approve on that page. The link works until ${formatLocal(new Date(info.expiresAt), cfg.schedule.timezone)}.`,
    '',
    ...emailLines(cfg, campaign),
    '',
  ].join('\n');
}

/**
 * What `outreach approve` shows before anything is approved: who it goes to and when, the QA
 * result, the email as a reader sees it, and the fingerprint that approves exactly this text.
 */
export function approvalSummary(deps: { store: Store; cfg: Config; now?: Date }, campaign: Campaign): string {
  const { store, cfg } = deps;
  const now = deps.now ?? new Date();
  const recipients = store.eligibleRecipients(campaign.segment, { minDaysBetweenEmails: cfg.rules.minDaysBetweenEmails, now }).length;
  const startsAt = nextCronRun(cfg.schedule.sendSlotsCron, cfg.schedule.timezone, now);
  return [
    `Campaign #${campaign.id} (${campaign.status})`,
    ...planLines(store, cfg, campaign, recipients, startsAt),
    '',
    ...emailLines(cfg, campaign),
    `Fingerprint: ${fingerprintOf(campaign)}`,
  ].join('\n');
}

/** Audience, timing, waves and the QA result: what an approver weighs besides the wording. */
function planLines(store: Store, cfg: Config, campaign: Campaign, recipients: number, startsAt: Date | null): string[] {
  const label = cfg.segments.find((s) => s.id === campaign.segment)?.label ?? campaign.segment;
  const start = startsAt ? formatLocal(startsAt, cfg.schedule.timezone) : 'no send slot is scheduled (check SEND_SLOTS_CRON)';
  const warnings = [
    ...campaign.qa.checks.filter((c) => c.level === 'warn').map((c) => `- ${c.message} (${c.code})`),
    ...(campaign.qa.ai?.issues ?? []).map((issue) => `- AI review: ${issue}`),
  ];
  return [
    `Feature: ${campaign.featureId}`,
    `Audience: ${label}`,
    `Would go to: ${recipients} ${recipients === 1 ? 'person' : 'people'} right now (consent given, not on the "do not email" list, not emailed in the last ${cfg.rules.minDaysBetweenEmails} days)`,
    `Sending would start: ${start}`,
    `How it goes out: ${wavesText(store, cfg, recipients, startsAt)}`,
    '',
    `QA verdict: ${campaign.qa.verdict}`,
    ...(warnings.length > 0 ? ['Warnings:', ...warnings] : ['Warnings: none']),
  ];
}

/** The email as the sample reader sees it, in plain text, between two rules. */
function emailLines(cfg: Config, campaign: Campaign): string[] {
  const rendered = renderEmail({ ...campaign, campaignId: campaign.id }, cfg, sampleRecipient(), previewLinks(cfg, campaign, campaign.linkUrl));
  const rule = '-'.repeat(60);
  return [
    rule,
    'The email as a reader will see it (plain-text version, sample reader):',
    '',
    `Subject: ${rendered.subject}`,
    `Preview line: ${campaign.preheader}`,
    '',
    rendered.text.trimEnd(),
    rule,
  ];
}

function wavesText(store: Store, cfg: Config, recipients: number, startsAt: Date | null): string {
  if (recipients === 0) {
    return 'nobody in this group can be emailed right now, so approving would fail. Check the contact list first.';
  }
  const r = cfg.rules;
  const cap = startsAt ? dailyCapFor(store, cfg, startsAt).cap : r.dailySendCap;
  const firstDay = Math.min(recipients, cap);
  const wave1 = firstDayWave(store, cfg, recipients, startsAt);
  const first = `wave 1 goes to the ${wave1} most recently active (${r.waveFirstPercent}%) at the send slot.`;
  const second =
    firstDay > wave1
      ? ` Wave 2, the other ${firstDay - wave1}, follows ${r.waveGapMinutes} minutes later, only if hard bounces stay under ${percent(r.hardBouncePauseRate)} and complaints under ${percent(r.complaintPauseRate)} of emails sent.`
      : '';
  const later =
    recipients > firstDay
      ? ` At most ${cap} emails go out on that sending day; the other ${recipients - firstDay} continue at the next send slots, and each sending day again starts with ${r.waveFirstPercent}% and the check.`
      : ` At most ${cap} emails go out on that sending day.`;
  return `${first}${second}${later}`;
}

function approvalHtml(text: string, url: string): string {
  const font = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:16px;background-color:#ffffff;color:#1f2328;font-family:${font};font-size:15px;line-height:22px;">
<p style="margin:0 0 16px 0;"><a href="${escapeHtml(url)}" style="display:inline-block;padding:12px 18px;background-color:#1a56db;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;">Review and approve</a></p>
<pre style="margin:0;white-space:pre-wrap;word-break:break-word;font-family:${font};font-size:14px;line-height:21px;">${escapeHtml(text)}</pre>
</body>
</html>
`;
}
