/**
 * The weekly emails: the list, one email's detail (content, checks, waves, who got it) and numbers.
 * The detail carries the content fingerprint, so an approval in the app binds exactly the version
 * the approver was shown, as the emailed approval link does.
 */
import type {
  EmailDetail,
  EmailListItem,
  EmailNumbers,
  EmailStage,
  EmailsPage,
  EmailsQuery,
  RecipientRow,
  RecipientsPage,
  RecipientsQuery,
  RecipientState,
  WaveView,
} from '../api/contract.js';
import { draftExpiresAt, fingerprintOf } from '../approval.js';
import { hasRole, type AuthUser } from '../auth/types.js';
import { EDITABLE_STATUSES } from '../db/store.js';
import { previewLinks, renderEmail, sampleRecipient } from '../email/render.js';
import type { Runtime } from '../runtime.js';
import type { Campaign, CampaignStatus } from '../types.js';
import { listUpdates } from '../updates/list.js';
import { localDay } from '../util/time.js';
import { campaignNumbers, recentNumbers } from './numbers.js';
import { featureNameOf, segmentLabelOf } from './this-week.js';

type Row = Record<string, unknown>;

const STAGE_OF: Record<CampaignStatus, EmailStage> = {
  draft: 'draft',
  blocked: 'blocked',
  pending_approval: 'waiting_for_ok',
  approved: 'scheduled',
  sending: 'sending',
  paused: 'paused',
  sent: 'sent',
  rejected: 'rejected',
  expired: 'expired',
  cancelled: 'cancelled',
  failed: 'failed',
};

const CANCELLABLE: readonly CampaignStatus[] = ['draft', 'blocked', 'pending_approval', 'approved', 'sending', 'paused'];

export function stageOf(status: CampaignStatus): EmailStage {
  return STAGE_OF[status];
}

export function statusesOf(stage: EmailStage): CampaignStatus[] {
  return (Object.keys(STAGE_OF) as CampaignStatus[]).filter((s) => STAGE_OF[s] === stage);
}

export function emailNumbers(rt: Runtime, campaignId: number): EmailNumbers {
  return campaignNumbers(rt.store, campaignId);
}

export function lastDaysNumbers(rt: Runtime, days: number): EmailNumbers {
  return recentNumbers(rt.store, rt.now(), days);
}

export function toListItem(rt: Runtime, c: Campaign): EmailListItem {
  return {
    id: c.id,
    subject: c.subject,
    featureId: c.featureId,
    featureName: featureNameOf(rt.store, c.featureId),
    segment: c.segment,
    segmentLabel: segmentLabelOf(rt.cfg, c.segment),
    stage: stageOf(c.status),
    createdAt: c.createdAt,
    sendAt: c.sendAt,
    sentAt: c.sentAt,
    numbers: campaignNumbers(rt.store, c.id),
  };
}

/** Newest first. The cursor is the id of the last email on the previous page. */
export function listEmails(rt: Runtime, q: EmailsQuery): EmailsPage {
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 20), 1), 100);
  const before = q.cursor && /^\d{1,10}$/.test(q.cursor) ? Number(q.cursor) : null;
  const where: string[] = [];
  const args: Array<string | number> = [];
  if (q.stage) {
    const statuses = statusesOf(q.stage);
    where.push(`status IN (${statuses.map(() => '?').join(', ')})`);
    args.push(...statuses);
  }
  if (before !== null) {
    where.push('id < ?');
    args.push(before);
  }
  const rows = rt.store.db
    .prepare(`SELECT id FROM campaigns ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`)
    .all(...args, limit + 1) as Row[];
  const page = rows.slice(0, limit).map((r) => rt.store.requireCampaign(Number(r.id)));
  const last = page[page.length - 1];
  return { items: page.map((c) => toListItem(rt, c)), nextCursor: rows.length > limit && last ? String(last.id) : null };
}

/** What the signed-in person may do with this email now. */
export function permissions(rt: Runtime, c: Campaign, user: AuthUser): EmailDetail['can'] {
  const approver = hasRole(user, 'approver');
  const passed = c.qa.verdict === 'pass';
  const now = rt.now();
  const approvable =
    (c.status === 'pending_approval' && !(c.expiresAt && Date.parse(c.expiresAt) <= now.getTime())) ||
    (c.status === 'draft' && passed && draftExpiresAt(rt.cfg, c) > now);
  return {
    approve: approver && approvable && passed,
    reject: approver && (c.status === 'draft' || c.status === 'pending_approval'),
    edit: approver && EDITABLE_STATUSES.includes(c.status),
    testSend: approver,
    pause: approver && (c.status === 'approved' || c.status === 'sending'),
    resume: approver && c.status === 'paused',
    cancel: approver && CANCELLABLE.includes(c.status),
    requestApproval: approver && c.status === 'draft' && passed,
  };
}

/** The email as the sample reader "Priya" sees it. */
export function renderPreview(rt: Runtime, c: Campaign): { html: string; text: string } {
  const rendered = renderEmail({ ...c, campaignId: c.id }, rt.cfg, sampleRecipient(), previewLinks(rt.cfg, c, c.linkUrl));
  return { html: rendered.html, text: rendered.text };
}

export function getEmailDetail(rt: Runtime, id: number, user: AuthUser): EmailDetail | null {
  const c = rt.store.getCampaign(id);
  if (!c) return null;
  const counts = recipientCounts(rt, id);
  return {
    email: toListItem(rt, c),
    content: {
      subject: c.subject,
      preheader: c.preheader,
      paragraphs: c.paragraphs,
      linkText: c.linkText,
      linkUrl: c.linkUrl,
      image: c.image,
      writer: c.writer,
    },
    fingerprint: fingerprintOf(c),
    previewUrls: { desktop: `/api/emails/${id}/preview?size=desktop`, phone: `/api/emails/${id}/preview?size=phone` },
    previewText: renderPreview(rt, c).text,
    facts: c.facts.map((f) => ({ id: f.id, fact: f.fact, quote: f.quote })),
    claims: c.claimMap.map((l) => ({ sentence: l.sentence, factIds: l.factIds })),
    checks: {
      verdict: c.qa.verdict,
      items: c.qa.checks.map((x) => ({ level: x.level, code: x.code, message: x.message })),
      aiSummary: c.qa.ai ? (c.qa.ai.issues.length > 0 ? c.qa.ai.issues.join(' ') : 'Claude read the email and found nothing to fix.') : null,
      checkedAt: c.qa.checkedAt,
    },
    approval: {
      requestedAt: c.approvalRequestedAt,
      expiresAt: c.expiresAt,
      approvedAt: c.approvedAt,
      approvedBy: c.approvedBy,
      decisionNote: c.decisionNote,
    },
    pausedReason: c.pausedReason,
    waves: waves(rt, c),
    recipientCounts: counts,
    can: permissions(rt, c, user),
    timeline: listUpdates(rt.store, user.id, { emailId: id, limit: 50 }).items,
  };
}

/** Sent emails grouped by sending day and wave, then what is still waiting. */
function waves(rt: Runtime, c: Campaign): WaveView[] {
  const rows = rt.store.db
    .prepare(
      `SELECT local_day AS day, wave, COUNT(*) AS sent, MAX(sent_at) AS at
       FROM recipients WHERE campaign_id = ? AND status = 'sent' AND local_day IS NOT NULL
       GROUP BY local_day, wave ORDER BY local_day, wave`,
    )
    .all(c.id) as Row[];
  const out: WaveView[] = rows.map((r) => ({
    day: String(r.day),
    wave: Number(r.wave) === 2 ? 2 : 1,
    planned: Number(r.sent),
    sent: Number(r.sent),
    state: 'done',
    at: typeof r.at === 'string' ? r.at : null,
  }));
  const queued = rt.store.db
    .prepare("SELECT wave, COUNT(*) AS n FROM recipients WHERE campaign_id = ? AND status = 'queued' GROUP BY wave ORDER BY wave")
    .all(c.id) as Row[];
  const when = c.nextWaveAt ?? c.sendAt;
  const day = localDay(when ? new Date(when) : rt.now(), rt.cfg.schedule.timezone);
  for (const q of queued) {
    const wave: 1 | 2 = Number(q.wave) === 2 ? 2 : 1;
    const state: WaveView['state'] = c.status === 'paused' ? 'paused' : c.status === 'sending' ? 'sending' : 'waiting';
    out.push({ day, wave, planned: Number(q.n), sent: 0, state, at: when });
  }
  return out;
}

const EMPTY_COUNTS: Record<RecipientState, number> = {
  queued: 0,
  sent: 0,
  delivered: 0,
  clicked: 0,
  replied: 0,
  bounced: 0,
  unsubscribed: 0,
  complained: 0,
  failed: 0,
  skipped: 0,
};

/** The furthest thing that happened for one person, in the order a person would care about. */
export function stateOfRecipient(status: string, events: ReadonlySet<string>, replied: boolean): RecipientState {
  if (status === 'queued' || status === 'failed' || status === 'skipped') return status;
  if (events.has('complaint')) return 'complained';
  if (events.has('unsubscribe')) return 'unsubscribed';
  if (events.has('hard_bounce')) return 'bounced';
  if (replied) return 'replied';
  if (events.has('click')) return 'clicked';
  if (events.has('delivery')) return 'delivered';
  return 'sent';
}

function recipientRows(rt: Runtime, campaignId: number): RecipientRow[] {
  const rows = rt.store.db
    .prepare(
      `SELECT r.contact_id, r.email, r.wave, r.status, r.sent_at, c.name,
              (SELECT GROUP_CONCAT(DISTINCT e.type) FROM email_events e
                WHERE e.campaign_id = r.campaign_id AND e.contact_id = r.contact_id) AS events,
              (SELECT t.id FROM mail_threads t
                WHERE t.campaign_id = r.campaign_id AND (t.contact_id = r.contact_id OR t.contact_email = r.email)
                  AND EXISTS (SELECT 1 FROM mail_messages m WHERE m.thread_id = t.id AND m.direction = 'in' AND m.kind = 'reply')
                ORDER BY t.id DESC LIMIT 1) AS thread_id
       FROM recipients r LEFT JOIN contacts c ON c.id = r.contact_id
       WHERE r.campaign_id = ? ORDER BY r.wave, r.sent_at IS NULL, r.sent_at, r.contact_id`,
    )
    .all(campaignId) as Row[];
  return rows.map((r) => {
    const events = new Set(typeof r.events === 'string' ? r.events.split(',') : []);
    const threadId = r.thread_id === null || r.thread_id === undefined ? null : Number(r.thread_id);
    return {
      contactId: Number(r.contact_id),
      name: typeof r.name === 'string' ? r.name : null,
      email: String(r.email),
      state: stateOfRecipient(String(r.status), events, threadId !== null),
      wave: Number(r.wave) === 2 ? 2 : 1,
      sentAt: typeof r.sent_at === 'string' ? r.sent_at : null,
      threadId,
    };
  });
}

export function recipientCounts(rt: Runtime, campaignId: number): Record<RecipientState, number> {
  const counts = { ...EMPTY_COUNTS };
  for (const row of recipientRows(rt, campaignId)) counts[row.state] += 1;
  return counts;
}

/** One page of who got the email. The cursor is the position in the list. */
export function listRecipients(rt: Runtime, campaignId: number, q: RecipientsQuery): RecipientsPage {
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 50), 1), 200);
  const start = q.cursor && /^\d{1,7}$/.test(q.cursor) ? Number(q.cursor) : 0;
  const all = recipientRows(rt, campaignId).filter((r) => !q.state || r.state === q.state);
  const items = all.slice(start, start + limit);
  return { items, nextCursor: start + limit < all.length ? String(start + limit) : null };
}
