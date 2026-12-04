/**
 * Sends Web Push for new updates. A push carries no payload: it only wakes the installed app,
 * whose service worker then fetches the newest unread updates with the person's own session.
 * So nothing private passes through Google's, Mozilla's or Apple's push services.
 */
import type { PushKind, TestResult, UpdateKind } from '../api/contract.js';
import type { Runtime } from '../runtime.js';
import { log } from '../util/log.js';
import { deleteSubscriptionById, markPushFailed, markPushOk, subscriptionsFor, type PushSubscriptionRow } from './repo.js';
import { ensureVapidKeys, pushPossible, settingValue, vapidAuthorization, type VapidKeys } from './vapid.js';

export const PUSH_KINDS: readonly PushKind[] = ['approval_needed', 'interested_reply', 'sending_paused', 'weekly_report', 'inbox_failing'];

/** Kinds that should wake a phone at once. */
const URGENT: ReadonlySet<PushKind> = new Set<PushKind>(['approval_needed', 'sending_paused']);

const MARKER = 'push_last_update_id';
const BATCH = 200;

export interface PushRequestInit {
  method: 'POST';
  headers: Record<string, string>;
  redirect: 'manual';
  signal?: AbortSignal;
}
/** The part of fetch a push needs; tests pass a fake. */
export type PushFetch = (url: string, init: PushRequestInit) => Promise<{ status: number }>;

export interface PushOptions {
  fetch?: PushFetch;
}

type Row = Record<string, unknown>;

/** Which push an update makes, if any. */
export function pushKindOf(kind: UpdateKind, label: string | null): PushKind | null {
  switch (kind) {
    case 'email.approval_requested':
      return 'approval_needed';
    case 'reply.received':
      return label === 'interested' || label === 'wants_call' ? 'interested_reply' : null;
    case 'email.paused':
    case 'email.late_limit':
    case 'sending.stopped':
      return 'sending_paused';
    case 'report.ready':
      return 'weekly_report';
    case 'inbox.failing':
      return 'inbox_failing';
    default:
      return null;
  }
}

/** NOTIFY_PUSH_KINDS as a set; all kinds when it was never saved. */
export function enabledPushKinds(rt: Runtime): Set<PushKind> {
  const saved = settingValue(rt, 'NOTIFY_PUSH_KINDS');
  if (saved === null) return new Set(PUSH_KINDS);
  return new Set(PUSH_KINDS.filter((k) => saved.split(',').map((s) => s.trim()).includes(k)));
}

/** People an update of this kind is for: approvals go to those who approve; the rest to everyone. */
function audience(rt: Runtime, kind: PushKind): number[] {
  const sql =
    kind === 'approval_needed'
      ? "SELECT id FROM users WHERE active = 1 AND receives_approvals = 1 AND role IN ('owner', 'approver')"
      : 'SELECT id FROM users WHERE active = 1';
  return (rt.store.db.prepare(sql).all() as Row[]).map((r) => Number(r.id));
}

const defaultFetch: PushFetch = async (url, init) => {
  const res = await fetch(url, { ...init, signal: init.signal ?? AbortSignal.timeout(10_000) });
  return { status: res.status };
};

/** One empty push to each subscription. Gone subscriptions are removed. */
export async function pushTo(
  rt: Runtime,
  subs: readonly PushSubscriptionRow[],
  keys: VapidKeys,
  opts: PushOptions & { urgent: boolean },
): Promise<{ ok: number; failed: number; removed: number }> {
  const send = opts.fetch ?? defaultFetch;
  const subject = `mailto:${rt.cfg.platform.privacyEmail}`;
  const result = { ok: 0, failed: 0, removed: 0 };
  for (const sub of subs) {
    try {
      const res = await send(sub.endpoint, {
        method: 'POST',
        redirect: 'manual',
        headers: {
          Authorization: vapidAuthorization(keys, sub.endpoint, subject, rt.now()),
          TTL: '86400',
          Urgency: opts.urgent ? 'high' : 'normal',
          'Content-Length': '0',
        },
      });
      if (res.status >= 200 && res.status < 300) {
        markPushOk(rt.store, sub.id, rt.now());
        result.ok += 1;
      } else if (res.status === 404 || res.status === 410) {
        deleteSubscriptionById(rt.store, sub.id);
        result.removed += 1;
      } else {
        result.failed += 1;
        if (markPushFailed(rt.store, sub.id)) result.removed += 1;
      }
    } catch {
      result.failed += 1;
      if (markPushFailed(rt.store, sub.id)) result.removed += 1;
    }
  }
  return result;
}

/**
 * Reads updates after the saved marker and pushes once per device that has something new.
 * The first run only sets the marker, so a new install never pushes old history.
 */
export async function dispatchPush(rt: Runtime, opts: PushOptions = {}): Promise<{ updates: number; pushed: number }> {
  const { store } = rt;
  const saved = store.getMeta(MARKER);
  const newest = Number((store.db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM updates').get() as Row).id);
  if (saved === null || !/^\d+$/.test(saved)) {
    store.setMeta(MARKER, String(newest));
    return { updates: 0, pushed: 0 };
  }
  const rows = store.db.prepare('SELECT id, kind, label FROM updates WHERE id > ? ORDER BY id LIMIT ?').all(Number(saved), BATCH) as Row[];
  if (rows.length === 0) return { updates: 0, pushed: 0 };
  store.setMeta(MARKER, String(rows[rows.length - 1]?.id ?? saved));

  const enabled = enabledPushKinds(rt);
  const users = new Set<number>();
  let urgent = false;
  for (const r of rows) {
    const kind = pushKindOf(String(r.kind) as UpdateKind, typeof r.label === 'string' ? r.label : null);
    if (!kind || !enabled.has(kind)) continue;
    for (const id of audience(rt, kind)) users.add(id);
    if (URGENT.has(kind)) urgent = true;
  }
  if (users.size === 0 || !pushPossible(rt.cfg.web.publicBaseUrl)) return { updates: rows.length, pushed: 0 };
  const subs = subscriptionsFor(store, [...users]);
  if (subs.length === 0) return { updates: rows.length, pushed: 0 };
  const result = await pushTo(rt, subs, ensureVapidKeys(rt), { ...opts, urgent });
  if (result.failed > 0) log.warn('some pushes failed', { failed: result.failed, removed: result.removed });
  return { updates: rows.length, pushed: result.ok };
}

/** "Send a test" in Settings: a push to the person's own devices. */
export async function sendTestPush(rt: Runtime, userId: number, opts: PushOptions = {}): Promise<TestResult> {
  if (!pushPossible(rt.cfg.web.publicBaseUrl)) {
    return { ok: false, message: 'Notifications need the app on an https address.', hint: 'Ask whoever set up the server to add a domain with https.' };
  }
  const subs = subscriptionsFor(rt.store, [userId]);
  if (subs.length === 0) {
    return { ok: false, message: 'This device is not set up for notifications yet.', hint: 'Switch on "Notifications on this device" first.' };
  }
  const result = await pushTo(rt, subs, ensureVapidKeys(rt), { ...opts, urgent: true });
  if (result.ok > 0) return { ok: true, message: `Test sent to ${result.ok} ${result.ok === 1 ? 'device' : 'devices'}. It should arrive in a few seconds.`, hint: null };
  return { ok: false, message: 'The test notification could not be delivered.', hint: 'Switch notifications off and on again on this device, then try once more.' };
}
