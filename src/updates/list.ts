/** Reading updates for one signed-in person: newest first, with their own unread marker. */
import type { UpdatesPage, UpdatesQuery } from '../api/contract.js';
import { toUpdateItem, type UpdatesDb } from './publish.js';

type Row = Record<string, unknown>;

export function lastReadId(store: UpdatesDb, userId: number): number {
  const row = store.db.prepare('SELECT last_read_id FROM update_reads WHERE user_id = ?').get(userId) as Row | undefined;
  return row ? Number(row.last_read_id) : 0;
}

export function listUpdates(store: UpdatesDb, userId: number, q: UpdatesQuery = {}): UpdatesPage {
  const limit = Math.min(Math.max(Math.trunc(q.limit ?? 30), 1), 100);
  const readUpTo = lastReadId(store, userId);
  const where: string[] = [];
  const args: Array<number | string> = [];
  if (q.before !== undefined) {
    where.push('id < ?');
    args.push(q.before);
  }
  if (q.unread === '1') {
    where.push('id > ?');
    args.push(readUpTo);
  }
  if (q.emailId !== undefined) {
    where.push('campaign_id = ?');
    args.push(q.emailId);
  }
  if (q.threadId !== undefined) {
    where.push('thread_id = ?');
    args.push(q.threadId);
  }
  if (q.contactId !== undefined) {
    where.push('contact_id = ?');
    args.push(q.contactId);
  }
  const sql = `SELECT * FROM updates ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY id DESC LIMIT ?`;
  // One extra row tells whether an older page exists.
  const rows = store.db.prepare(sql).all(...args, limit + 1) as Row[];
  const page = rows.slice(0, limit).map((r) => toUpdateItem(r, readUpTo));
  const last = page[page.length - 1];
  return { items: page, nextBefore: rows.length > limit && last ? last.id : null, unread: unreadCount(store, userId) };
}

export function unreadCount(store: UpdatesDb, userId: number): number {
  const row = store.db.prepare('SELECT COUNT(*) AS n FROM updates WHERE id > ?').get(lastReadId(store, userId)) as Row;
  return Number(row.n);
}

/** Marks `upToId` and everything older as read. Never moves the marker backwards. */
export function markRead(store: UpdatesDb, userId: number, upToId: number): number {
  const newest = store.db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM updates').get() as Row;
  const target = Math.max(0, Math.min(Math.trunc(upToId), Number(newest.id)));
  store.db
    .prepare(
      `INSERT INTO update_reads (user_id, last_read_id, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id), updated_at = excluded.updated_at`,
    )
    .run(userId, target, new Date().toISOString());
  return unreadCount(store, userId);
}
