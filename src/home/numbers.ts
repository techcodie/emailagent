/**
 * The numbers on Home and on each weekly email: sent, delivered, clicks, replies and the rest.
 * Each person counts once per number (two clicks by Meera are one click), so the figures match
 * what a person would count by hand. Replies come from the inbox tables; machine messages
 * (out of office, bounces) are not replies.
 */
import type { EmailNumbers } from '../api/contract.js';
import type { Store } from '../db/store.js';

type Row = Record<string, unknown>;

const n = (v: unknown): number => (typeof v === 'number' ? v : Number(v ?? 0)) || 0;

/** A person's key in email_events: the contact, else the address hash, else the row itself. */
const PERSON = "COALESCE(CAST(e.contact_id AS TEXT), e.email_hash, CAST(e.id AS TEXT))";

/** Labels that mean "this person wants to hear more". */
export const INTERESTED_LABELS = ['interested', 'wants_call'] as const;

export function zeroNumbers(): EmailNumbers {
  return { recipients: 0, sent: 0, delivered: 0, clicks: 0, replies: 0, interested: 0, unsubscribes: 0, bounces: 0, complaints: 0 };
}

/** One weekly email's numbers. */
export function campaignNumbers(store: Store, campaignId: number): EmailNumbers {
  const r = store.db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END) AS sent
       FROM recipients WHERE campaign_id = ?`,
    )
    .get(campaignId) as Row;
  const events = eventCounts(store, 'e.campaign_id = @id', { id: campaignId });
  const replies = replyCounts(store, 't.campaign_id = @id', { id: campaignId });
  return { recipients: n(r.total), sent: n(r.sent), ...events, ...replies };
}

/** Everything sent and heard back in the last `days` days, across all weekly emails. */
export function recentNumbers(store: Store, now: Date, days: number): EmailNumbers {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const r = store.db.prepare("SELECT COUNT(*) AS sent FROM recipients WHERE status = 'sent' AND sent_at >= ?").get(since) as Row;
  const events = eventCounts(store, 'e.created_at >= @since', { since });
  const replies = replyCounts(store, 'm.sent_at >= @since', { since });
  return { recipients: n(r.sent), sent: n(r.sent), ...events, ...replies };
}

type EventPart = Pick<EmailNumbers, 'delivered' | 'clicks' | 'unsubscribes' | 'bounces' | 'complaints'>;

function eventCounts(store: Store, where: string, args: Record<string, string | number>): EventPart {
  // Per campaign and person, so the 30-day view counts Meera once for each email she clicked.
  const rows = store.db
    .prepare(
      `SELECT e.type AS type, COUNT(DISTINCT COALESCE(CAST(e.campaign_id AS TEXT), '') || ':' || ${PERSON}) AS people
       FROM email_events e WHERE ${where} GROUP BY e.type`,
    )
    .all(args) as Row[];
  const of = (type: string): number => n(rows.find((row) => row.type === type)?.people);
  return {
    delivered: of('delivery'),
    clicks: of('click'),
    unsubscribes: of('unsubscribe'),
    bounces: of('hard_bounce'),
    complaints: of('complaint'),
  };
}

function replyCounts(store: Store, where: string, args: Record<string, string | number>): Pick<EmailNumbers, 'replies' | 'interested'> {
  const labels = INTERESTED_LABELS.map((l) => `'${l}'`).join(', ');
  const row = store.db
    .prepare(
      `SELECT COUNT(DISTINCT t.id) AS replies,
              COUNT(DISTINCT CASE WHEN t.label IN (${labels}) THEN t.id END) AS interested
       FROM mail_threads t JOIN mail_messages m ON m.thread_id = t.id
       WHERE m.direction = 'in' AND m.kind = 'reply' AND ${where}`,
    )
    .get(args) as Row;
  return { replies: n(row.replies), interested: n(row.interested) };
}

/** Open threads where someone is waiting for an answer. */
export function threadsNeedingReply(store: Store): number {
  const row = store.db.prepare('SELECT COUNT(*) AS n FROM mail_threads WHERE needs_reply = 1 AND done = 0').get() as Row;
  return n(row.n);
}
