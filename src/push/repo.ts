/**
 * Push subscriptions: one row per installed app (browser) of a signed-in person. A subscription
 * the push service says is gone (404/410), or that failed five times in a row, is removed.
 */
import type { Store } from '../db/store.js';

export interface PushSubscriptionRow {
  id: number;
  userId: number;
  endpoint: string;
  p256dh: string;
  auth: string;
  failures: number;
}

type Row = Record<string, unknown>;

export const MAX_FAILURES = 5;

/**
 * Push services the app will post to. The endpoint comes from the browser, so it is checked
 * against the services browsers really use: the server never posts to an address a person typed.
 */
const PUSH_HOSTS = ['fcm.googleapis.com', 'android.googleapis.com', 'push.services.mozilla.com', 'notify.windows.com', 'push.apple.com'];

export function allowedEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

function toRow(r: Row): PushSubscriptionRow {
  return {
    id: Number(r.id),
    userId: Number(r.user_id),
    endpoint: String(r.endpoint),
    p256dh: String(r.p256dh),
    auth: String(r.auth),
    failures: Number(r.failures ?? 0),
  };
}

/** Saves this device for the person; a device that moves to another person moves with it. */
export function saveSubscription(store: Store, userId: number, sub: { endpoint: string; p256dh: string; auth: string }, now: Date = new Date()): void {
  store.db
    .prepare(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at, failures) VALUES (?, ?, ?, ?, ?, 0)
       ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, failures = 0`,
    )
    .run(userId, sub.endpoint, sub.p256dh, sub.auth, now.toISOString());
}

export function deleteSubscription(store: Store, endpoint: string, userId?: number): boolean {
  const result =
    userId === undefined
      ? store.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint)
      : store.db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?').run(endpoint, userId);
  return result.changes > 0;
}

/** Subscriptions of active people, optionally only some of them. */
export function subscriptionsFor(store: Store, userIds?: readonly number[]): PushSubscriptionRow[] {
  const rows = store.db
    .prepare('SELECT s.* FROM push_subscriptions s JOIN users u ON u.id = s.user_id WHERE u.active = 1 ORDER BY s.id')
    .all() as Row[];
  const list = rows.map(toRow);
  if (!userIds) return list;
  const wanted = new Set(userIds);
  return list.filter((s) => wanted.has(s.userId));
}

export function markPushOk(store: Store, id: number, now: Date = new Date()): void {
  store.db.prepare('UPDATE push_subscriptions SET failures = 0, last_ok_at = ? WHERE id = ?').run(now.toISOString(), id);
}

/** Counts a failure; removes the subscription at the fifth in a row. Returns true when removed. */
export function markPushFailed(store: Store, id: number): boolean {
  store.db.prepare('UPDATE push_subscriptions SET failures = failures + 1 WHERE id = ?').run(id);
  const row = store.db.prepare('SELECT failures FROM push_subscriptions WHERE id = ?').get(id) as Row | undefined;
  if (row && Number(row.failures) >= MAX_FAILURES) {
    store.db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id);
    return true;
  }
  return false;
}

export function deleteSubscriptionById(store: Store, id: number): void {
  store.db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id);
}
