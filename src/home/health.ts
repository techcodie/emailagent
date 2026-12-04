/**
 * The health card on Home: today's sends against the cap, bounce and complaint rates against the
 * automatic pause limits, the warm-up step, and whether the inbox, Claude and sending are fine.
 */
import type { ClaudeStatus, HealthView, MailboxStatus, RateView, SendingState } from '../api/contract.js';
import type { Store } from '../db/store.js';
import { mailboxStatus } from '../inbox/service.js';
import type { Runtime } from '../runtime.js';
import { dailyCapFor } from '../send/worker.js';

type Row = Record<string, unknown>;

/** From this share of a limit on, the meter turns amber, so there is time to act before a pause. */
const NEAR_SHARE = 0.5;

export function rateView(count: number, sent: number, limit: number): RateView {
  const value = sent > 0 ? count / sent : 0;
  const state = value >= limit ? 'over' : value >= limit * NEAR_SHARE ? 'near' : 'ok';
  return { value, limit, state };
}

export function sendingState(store: Store): SendingState {
  const s = store.sendingStopped();
  if (!s.stopped) return { stopped: false, reason: null, at: null, by: null };
  const row = store.db
    .prepare("SELECT actor FROM audit_log WHERE action = 'sending.stop_all' ORDER BY id DESC LIMIT 1")
    .get() as Row | undefined;
  return { stopped: true, reason: s.reason, at: s.at, by: row ? personName(String(row.actor)) : null };
}

/** "app (Anil)" → "Anil"; "claude (Claude) for Anil" → "Claude for Anil"; others as they are. */
export function personName(actor: string): string {
  const app = /^app \((.+)\)$/.exec(actor);
  if (app?.[1]) return app[1];
  const claude = /^claude \((.+)\) for (.+)$/.exec(actor);
  if (claude?.[1] && claude[2]) return `${claude[1]} for ${claude[2]}`;
  return actor;
}

export function claudeStatus(rt: Runtime): ClaudeStatus {
  if (rt.cfg.llm.provider === 'offline' || rt.llm === null) return 'off';
  const saved = rt.store.getMeta('claude_status');
  return saved === 'ok' || saved === 'failing' ? saved : 'not_checked';
}

/** The inbox builder's status, or a plain stand-in while the inbox is not connected or not built. */
export function inboxStatus(rt: Runtime): MailboxStatus {
  try {
    return mailboxStatus(rt);
  } catch {
    const mode = rt.demo ? 'demo' : rt.cfg.mail.imap ? 'imap' : 'off';
    return {
      mode,
      connected: false,
      failing: false,
      lastCheckAt: rt.store.getMeta('imap_last_check_at'),
      lastOkAt: rt.store.getMeta('imap_last_ok_at'),
      nextCheckAt: null,
      message: mode === 'off' ? 'Connect your email account so replies show up in the app.' : null,
    };
  }
}

export function buildHealth(rt: Runtime): HealthView {
  const { store, cfg } = rt;
  const now = rt.now();
  const { cap, sentThatDay, dayNumber } = dailyCapFor(store, cfg, now);
  const caps = cfg.rules.warmupDailyCaps;
  const warmup = dayNumber <= caps.length ? { day: dayNumber, of: caps.length, cap } : null;
  const since = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const bounces = store.db
    .prepare(
      `SELECT COUNT(DISTINCT COALESCE(CAST(campaign_id AS TEXT), '') || ':' || COALESCE(CAST(contact_id AS TEXT), email_hash, CAST(id AS TEXT))) AS n
       FROM email_events WHERE type = 'hard_bounce' AND created_at >= ?`,
    )
    .get(since) as Row;
  const complaints = store.complaintStats30d(now);
  return {
    dailyCap: cap,
    sentToday: sentThatDay,
    warmup,
    bounceRate: rateView(Number(bounces.n ?? 0), complaints.sent, cfg.rules.hardBouncePauseRate),
    complaintRate: rateView(complaints.complaints, complaints.sent, cfg.rules.complaintPauseRate),
    sending: sendingState(store),
    inbox: inboxStatus(rt),
    claude: claudeStatus(rt),
  };
}
