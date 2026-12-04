/**
 * One store of updates, fed by every event: the timeline on Home, the bell and push all read it.
 * Titles are plain lines built from current rows and never hold an email address.
 */
import type BetterSqlite3 from 'better-sqlite3';
import type { InboxLabel, UpdateItem, UpdateKind, UpdateTone } from '../api/contract.js';

export interface NewUpdate {
  kind: UpdateKind;
  title: string;
  body?: string | null;
  href?: string | null;
  tone: UpdateTone;
  actor?: string | null;
  campaignId?: number | null;
  threadId?: number | null;
  contactId?: number | null;
  label?: InboxLabel | null;
  /** The same key is published once (for example "audit:42" or "inbox.failing:2026-12-05"). */
  dedupeKey?: string | null;
  /** When it happened; defaults to now. The demo seeder spreads updates over past days. */
  at?: string;
}

/** Only the database handle is needed, so this module never imports the Store class (no cycle). */
export interface UpdatesDb {
  readonly db: BetterSqlite3.Database;
}

type Row = Record<string, unknown>;

const TITLE_MAX = 200;
const BODY_MAX = 500;

/** Saves an update. Returns null when an update with the same dedupe key already exists. */
export function publishUpdate(store: UpdatesDb, u: NewUpdate): UpdateItem | null {
  const result = store.db
    .prepare(
      `INSERT OR IGNORE INTO updates (kind, title, body, href, tone, actor, campaign_id, thread_id, contact_id, label, dedupe_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      u.kind,
      clip(u.title, TITLE_MAX),
      u.body ? clip(u.body, BODY_MAX) : null,
      u.href ?? null,
      u.tone,
      u.actor ?? null,
      u.campaignId ?? null,
      u.threadId ?? null,
      u.contactId ?? null,
      u.label ?? null,
      u.dedupeKey ?? null,
      u.at ?? new Date().toISOString(),
    );
  if (result.changes === 0) return null;
  const row = store.db.prepare('SELECT * FROM updates WHERE id = ?').get(result.lastInsertRowid) as Row;
  return toUpdateItem(row, 0);
}

/** A database row as the app sees it. `lastReadId` decides the unread dot. */
export function toUpdateItem(r: Row, lastReadId: number): UpdateItem {
  const id = Number(r.id);
  return {
    id,
    kind: String(r.kind) as UpdateKind,
    title: String(r.title),
    body: r.body === null || r.body === undefined ? null : String(r.body),
    href: r.href === null || r.href === undefined ? null : String(r.href),
    tone: String(r.tone) as UpdateTone,
    actor: r.actor === null || r.actor === undefined ? null : String(r.actor),
    emailId: numOrNull(r.campaign_id),
    threadId: numOrNull(r.thread_id),
    contactId: numOrNull(r.contact_id),
    label: r.label === null || r.label === undefined ? null : (String(r.label) as InboxLabel),
    at: String(r.created_at),
    unread: id > lastReadId,
  };
}

function numOrNull(v: unknown): number | null {
  return v === null || v === undefined ? null : Number(v);
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}
