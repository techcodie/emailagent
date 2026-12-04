/** The inbox tables (mail_threads, mail_messages): reads and writes in one place. */
import type { InboxFilter, InboxLabel, ReplySuggestion, ThreadListItem, ThreadMessage } from '../api/contract.js';
import type { Store } from '../db/store.js';
import { emailHash, normalizeEmail } from '../util/crypto.js';

type Row = Record<string, unknown>;

export interface ThreadRow {
  id: number;
  contactId: number | null;
  contactEmail: string;
  campaignId: number | null;
  subject: string;
  label: InboxLabel | null;
  summary: string | null;
  needsReply: boolean;
  unread: boolean;
  done: boolean;
  suggestion: ReplySuggestion | null;
  lastMessageAt: string;
}

export interface MessageRow {
  id: number;
  threadId: number;
  direction: 'in' | 'out';
  kind: 'campaign' | 'reply' | 'bounce' | 'auto';
  messageId: string | null;
  inReplyTo: string | null;
  refs: string[];
  fromEmail: string;
  fromName: string | null;
  to: string[];
  subject: string;
  text: string;
  htmlSafe: string | null;
  hasRemoteImages: boolean;
  label: InboxLabel | null;
  summary: string | null;
  triageBy: 'claude' | 'rules' | null;
  sentBy: string | null;
  sentAt: string;
}

export type NewMessage = Omit<MessageRow, 'id'> & { imapUid?: number | null };

const str = (v: unknown): string => (typeof v === 'string' ? v : v === null || v === undefined ? '' : String(v));
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const numOrNull = (v: unknown): number | null => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : null);

function jsonList(value: unknown): string[] {
  try {
    const parsed: unknown = JSON.parse(str(value) || '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function suggestionOf(value: unknown): ReplySuggestion | null {
  if (typeof value !== 'string' || !value) return null;
  try {
    return JSON.parse(value) as ReplySuggestion;
  } catch {
    return null;
  }
}

export function mapThread(r: Row): ThreadRow {
  return {
    id: Number(r.id),
    contactId: numOrNull(r.contact_id),
    contactEmail: str(r.contact_email),
    campaignId: numOrNull(r.campaign_id),
    subject: str(r.subject),
    label: (strOrNull(r.label) as InboxLabel | null) ?? null,
    summary: strOrNull(r.summary),
    needsReply: Number(r.needs_reply) === 1,
    unread: Number(r.unread) === 1,
    done: Number(r.done) === 1,
    suggestion: suggestionOf(r.suggestion),
    lastMessageAt: str(r.last_message_at),
  };
}

function mapMessage(r: Row): MessageRow {
  return {
    id: Number(r.id),
    threadId: Number(r.thread_id),
    direction: str(r.direction) === 'out' ? 'out' : 'in',
    kind: str(r.kind) as MessageRow['kind'],
    messageId: strOrNull(r.message_id),
    inReplyTo: strOrNull(r.in_reply_to),
    refs: jsonList(r.refs),
    fromEmail: str(r.from_email),
    fromName: strOrNull(r.from_name),
    to: jsonList(r.to_json),
    subject: str(r.subject),
    text: str(r.text_body),
    htmlSafe: strOrNull(r.html_safe),
    hasRemoteImages: Number(r.has_remote_images) === 1,
    label: (strOrNull(r.label) as InboxLabel | null) ?? null,
    summary: strOrNull(r.summary),
    triageBy: (strOrNull(r.triage_by) as MessageRow['triageBy']) ?? null,
    sentBy: strOrNull(r.sent_by),
    sentAt: str(r.sent_at),
  };
}

export function getThreadRow(store: Store, id: number): ThreadRow | null {
  const r = store.db.prepare('SELECT * FROM mail_threads WHERE id = ?').get(id) as Row | undefined;
  return r ? mapThread(r) : null;
}

export function threadMessages(store: Store, threadId: number): MessageRow[] {
  return (store.db.prepare('SELECT * FROM mail_messages WHERE thread_id = ? ORDER BY sent_at, id').all(threadId) as Row[]).map(mapMessage);
}

export function getMessageRow(store: Store, id: number): MessageRow | null {
  const r = store.db.prepare('SELECT * FROM mail_messages WHERE id = ?').get(id) as Row | undefined;
  return r ? mapMessage(r) : null;
}

export function threadIdByMessageId(store: Store, messageId: string): number | null {
  const r = store.db.prepare('SELECT thread_id FROM mail_messages WHERE message_id = ?').get(messageId) as Row | undefined;
  return r ? Number(r.thread_id) : null;
}

export function messageExists(store: Store, messageId: string): boolean {
  return store.db.prepare('SELECT 1 FROM mail_messages WHERE message_id = ?').get(messageId) !== undefined;
}

export function createThread(
  store: Store,
  t: { contactId: number | null; contactEmail: string; campaignId: number | null; subject: string; at: string },
): number {
  const now = new Date().toISOString();
  const result = store.db
    .prepare(
      `INSERT INTO mail_threads (contact_id, contact_email, campaign_id, subject, needs_reply, unread, done, last_message_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 0, 0, ?, ?, ?)`,
    )
    .run(t.contactId, normalizeEmail(t.contactEmail), t.campaignId, t.subject.slice(0, 300), t.at, now, now);
  return Number(result.lastInsertRowid);
}

export function findCampaignThread(store: Store, contactEmail: string, campaignId: number): number | null {
  const r = store.db
    .prepare('SELECT id FROM mail_threads WHERE contact_email = ? AND campaign_id = ? ORDER BY id DESC LIMIT 1')
    .get(normalizeEmail(contactEmail), campaignId) as Row | undefined;
  return r ? Number(r.id) : null;
}

/** The contact's newest thread that is not done and had mail since `sinceIso`. */
export function newestOpenThread(store: Store, contactEmail: string, sinceIso: string): number | null {
  const r = store.db
    .prepare('SELECT id FROM mail_threads WHERE contact_email = ? AND done = 0 AND last_message_at >= ? ORDER BY last_message_at DESC LIMIT 1')
    .get(normalizeEmail(contactEmail), sinceIso) as Row | undefined;
  return r ? Number(r.id) : null;
}

/** Inserts a message; false when its Message-ID is already stored (fetched twice). */
export function insertMessage(store: Store, m: NewMessage): number | null {
  const result = store.db
    .prepare(
      `INSERT OR IGNORE INTO mail_messages (thread_id, direction, kind, message_id, in_reply_to, refs, from_email, from_name, to_json, subject,
         text_body, html_safe, has_remote_images, label, summary, triage_by, imap_uid, sent_by, sent_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      m.threadId,
      m.direction,
      m.kind,
      m.messageId,
      m.inReplyTo,
      JSON.stringify(m.refs.slice(0, 50)),
      m.fromEmail,
      m.fromName,
      JSON.stringify(m.to),
      m.subject.slice(0, 300),
      m.text,
      m.htmlSafe,
      m.hasRemoteImages ? 1 : 0,
      m.label,
      m.summary,
      m.triageBy,
      m.imapUid ?? null,
      m.sentBy,
      m.sentAt,
      new Date().toISOString(),
    );
  if (result.changes === 0) return null;
  store.db
    .prepare('UPDATE mail_threads SET last_message_at = MAX(last_message_at, ?), updated_at = ? WHERE id = ?')
    .run(m.sentAt, new Date().toISOString(), m.threadId);
  return Number(result.lastInsertRowid);
}

export function updateThread(
  store: Store,
  id: number,
  patch: Partial<{ label: InboxLabel | null; summary: string | null; needsReply: boolean; unread: boolean; done: boolean; suggestion: ReplySuggestion | null; contactId: number | null }>,
): void {
  const sets: string[] = [];
  const values: unknown[] = [];
  const add = (column: string, value: unknown): void => {
    sets.push(`${column} = ?`);
    values.push(value);
  };
  if (patch.label !== undefined) add('label', patch.label);
  if (patch.summary !== undefined) add('summary', patch.summary);
  if (patch.needsReply !== undefined) add('needs_reply', patch.needsReply ? 1 : 0);
  if (patch.unread !== undefined) add('unread', patch.unread ? 1 : 0);
  if (patch.done !== undefined) add('done', patch.done ? 1 : 0);
  if (patch.suggestion !== undefined) add('suggestion', patch.suggestion ? JSON.stringify(patch.suggestion) : null);
  if (patch.contactId !== undefined) add('contact_id', patch.contactId);
  if (sets.length === 0) return;
  add('updated_at', new Date().toISOString());
  store.db.prepare(`UPDATE mail_threads SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
}

const FILTER_SQL: Record<InboxFilter, string> = {
  needs_reply: 't.needs_reply = 1 AND t.done = 0',
  interested: "t.label IN ('interested', 'wants_call') AND t.done = 0",
  all: '1 = 1',
  done: 't.done = 1',
};

export function countThreads(store: Store): Record<InboxFilter, number> {
  const out = { needs_reply: 0, interested: 0, all: 0, done: 0 } as Record<InboxFilter, number>;
  for (const filter of Object.keys(FILTER_SQL) as InboxFilter[]) {
    const r = store.db.prepare(`SELECT COUNT(*) AS n FROM mail_threads t WHERE ${FILTER_SQL[filter]}`).get() as Row;
    out[filter] = Number(r.n);
  }
  return out;
}

/** Newest first. The cursor is "<last_message_at>|<id>" of the last row shown. */
export function listThreadRows(
  store: Store,
  q: { filter: InboxFilter; search: string | null; cursor: string | null; limit: number },
): { rows: ThreadRow[]; nextCursor: string | null } {
  const where = [FILTER_SQL[q.filter]];
  const values: unknown[] = [];
  if (q.search) {
    const like = `%${q.search.replace(/[%_\\]/g, (c) => `\\${c}`)}%`;
    where.push(
      `(t.subject LIKE ? ESCAPE '\\' OR t.summary LIKE ? ESCAPE '\\' OR t.contact_email LIKE ? ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM contacts c WHERE c.id = t.contact_id AND c.name LIKE ? ESCAPE '\\'))`,
    );
    values.push(like, like, like, like);
  }
  if (q.cursor) {
    const bar = q.cursor.lastIndexOf('|');
    const at = q.cursor.slice(0, bar);
    const id = Number(q.cursor.slice(bar + 1));
    if (bar > 0 && Number.isInteger(id)) {
      where.push('(t.last_message_at < ? OR (t.last_message_at = ? AND t.id < ?))');
      values.push(at, at, id);
    }
  }
  const rows = (
    store.db
      .prepare(`SELECT t.* FROM mail_threads t WHERE ${where.join(' AND ')} ORDER BY t.last_message_at DESC, t.id DESC LIMIT ?`)
      .all(...values, q.limit + 1) as Row[]
  ).map(mapThread);
  const more = rows.length > q.limit;
  const page = rows.slice(0, q.limit);
  const last = page[page.length - 1];
  return { rows: page, nextCursor: more && last ? `${last.lastMessageAt}|${last.id}` : null };
}

export function toListItem(store: Store, t: ThreadRow): ThreadListItem {
  const newest = store.db
    .prepare("SELECT text_body, COUNT(*) OVER () AS n FROM mail_messages WHERE thread_id = ? ORDER BY sent_at DESC, id DESC LIMIT 1")
    .get(t.id) as Row | undefined;
  const contact = t.contactId === null ? null : (store.db.prepare('SELECT name FROM contacts WHERE id = ?').get(t.contactId) as Row | undefined);
  return {
    id: t.id,
    contactId: t.contactId,
    contactName: contact ? strOrNull(contact.name) : null,
    contactEmail: t.contactEmail,
    subject: t.subject,
    snippet: str(newest?.text_body).replace(/\s+/g, ' ').trim().slice(0, 140),
    label: t.label,
    summary: t.summary,
    unread: t.unread,
    needsReply: t.needsReply,
    done: t.done,
    doNotEmail: store.isSuppressedHash(emailHash(t.contactEmail)),
    messageCount: Number(newest?.n ?? 0),
    lastMessageAt: t.lastMessageAt,
    emailId: t.campaignId,
  };
}

export function toThreadMessage(m: MessageRow): ThreadMessage {
  return {
    id: m.id,
    direction: m.direction,
    kind: m.kind,
    fromName: m.fromName,
    fromEmail: m.fromEmail,
    to: m.to,
    at: m.sentAt,
    subject: m.subject,
    text: m.text,
    htmlUrl: m.htmlSafe ? `/api/inbox/messages/${m.id}/html` : null,
    hasRemoteImages: m.hasRemoteImages,
    label: m.label,
    summary: m.summary,
    sentBy: m.sentBy,
  };
}
