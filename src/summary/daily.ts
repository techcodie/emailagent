/**
 * The optional daily summary email (off by default): at NOTIFY_DAILY_TIME in the company's time
 * zone, if anything happened in the last 24 hours, the report recipients get one plain email with
 * the counts and the list of updates, each with a link into the app. Update titles never hold an
 * email address, so neither does the summary.
 */
import type { UpdateItem } from '../api/contract.js';
import { escapeHtml } from '../email/render.js';
import { recentNumbers } from '../home/numbers.js';
import { settingValue } from '../push/vapid.js';
import type { Runtime } from '../runtime.js';
import { toTransportError } from '../send/transport.js';
import { publishUpdate, toUpdateItem } from '../updates/publish.js';
import { log } from '../util/log.js';
import { localDay } from '../util/time.js';

export type DailySummaryOutcome = 'off' | 'not_due' | 'already_sent' | 'nothing_new' | 'sent' | 'failed';

const DEFAULT_TIME = '18:00';
const LAST_KEY = 'daily_summary_last_at';
const MAX_ITEMS = 40;

type Row = Record<string, unknown>;

export function dailySummaryPrefs(rt: Runtime): { enabled: boolean; time: string } {
  const enabled = settingValue(rt, 'NOTIFY_DAILY_SUMMARY') === 'true';
  const time = settingValue(rt, 'NOTIFY_DAILY_TIME');
  return { enabled, time: time && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? time : DEFAULT_TIME };
}

/** "18:05" in the company's time zone. */
export function localClock(date: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timezone }).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  return `${get('hour')}:${get('minute')}`;
}

/** Due once a day, at or after the chosen time, and not yet sent today. */
export function summaryDue(rt: Runtime, now: Date, time: string): boolean {
  const tz = rt.cfg.schedule.timezone;
  if (localClock(now, tz) < time) return false;
  const last = rt.store.getMeta(LAST_KEY);
  return !last || localDay(new Date(last), tz) !== localDay(now, tz);
}

export function updatesSince(rt: Runtime, sinceIso: string): UpdateItem[] {
  const rows = rt.store.db
    .prepare("SELECT * FROM updates WHERE created_at >= ? AND kind != 'summary.sent' ORDER BY id DESC LIMIT ?")
    .all(sinceIso, MAX_ITEMS + 1) as Row[];
  return rows.map((r) => toUpdateItem(r, Number.MAX_SAFE_INTEGER));
}

export function buildSummaryEmail(rt: Runtime, items: readonly UpdateItem[], now: Date): { subject: string; text: string; html: string } {
  const { cfg } = rt;
  const base = cfg.web.publicBaseUrl.replace(/\/+$/, '');
  const day = recentNumbers(rt.store, now, 1);
  const shown = items.slice(0, MAX_ITEMS);
  const time = (iso: string) => localClock(new Date(iso), cfg.schedule.timezone);
  const counts = [
    `Emails sent: ${day.sent}`,
    `Replies: ${day.replies} (interested: ${day.interested})`,
    `Unsubscribes: ${day.unsubscribes}`,
    `Bounces: ${day.bounces}`,
  ];
  const lines = shown.map((u) => `- ${time(u.at)}  ${u.title}${u.href ? `\n  ${base}${u.href}` : ''}`);
  const more = items.length > MAX_ITEMS ? ['', 'There is more in the app.'] : [];
  const subject = `${cfg.platform.name}: your day in ${items.length > MAX_ITEMS ? `${MAX_ITEMS}+` : items.length} ${items.length === 1 ? 'update' : 'updates'}`;
  const text = [
    `Here is what happened in the last 24 hours.`,
    '',
    ...counts,
    '',
    'Updates, newest first:',
    ...lines,
    ...more,
    '',
    `Open the app: ${base}/`,
    'You get this because the daily summary is on. Switch it off in Settings, Notifications.',
    '',
  ].join('\n');
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;padding:16px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:15px;line-height:22px;color:#1f2328;"><pre style="white-space:pre-wrap;word-break:break-word;font-family:inherit;margin:0;">${escapeHtml(text)}</pre></body></html>`;
  return { subject, text, html };
}

/** Runs from the job every 15 minutes; `force` sends now (tests and a manual run). */
export async function runDailySummary(rt: Runtime, opts: { force?: boolean } = {}): Promise<DailySummaryOutcome> {
  const prefs = dailySummaryPrefs(rt);
  if (!prefs.enabled && !opts.force) return 'off';
  const now = rt.now();
  if (!opts.force && !summaryDue(rt, now, prefs.time)) {
    return rt.store.getMeta(LAST_KEY) && localClock(now, rt.cfg.schedule.timezone) >= prefs.time ? 'already_sent' : 'not_due';
  }
  // Marked first, so a slow or failing mail server never sends the same summary twice.
  rt.store.setMeta(LAST_KEY, now.toISOString());
  const items = updatesSince(rt, new Date(now.getTime() - 86_400_000).toISOString());
  if (items.length === 0) return 'nothing_new';
  const email = buildSummaryEmail(rt, items, now);
  let sent = 0;
  for (const to of rt.cfg.people.reportTo) {
    try {
      await rt.transport.send({ from: rt.cfg.mail.from, to, replyTo: null, subject: email.subject, html: email.html, text: email.text, headers: {} });
      sent += 1;
    } catch (err) {
      log.warn('daily summary not sent', { responseCode: toTransportError(err).responseCode });
    }
  }
  if (sent === 0) return 'failed';
  publishUpdate(rt.store, {
    kind: 'summary.sent',
    tone: 'neutral',
    title: 'Daily summary emailed',
    body: `${items.length} ${items.length === 1 ? 'update' : 'updates'} from the last 24 hours`,
    actor: 'Automatic',
    dedupeKey: `summary.sent:${localDay(now, rt.cfg.schedule.timezone)}`,
    at: now.toISOString(),
  });
  return 'sent';
}
