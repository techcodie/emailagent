import type { Config } from './config.js';
import type { Store } from './db/store.js';
import { escapeHtml } from './email/render.js';
import { toTransportError } from './send/transport.js';
import type { Campaign, CampaignStats, SuppressionReason, Transport } from './types.js';
import { formatLocal } from './util/time.js';
import { log } from './util/log.js';

export interface WeeklyReport {
  subject: string;
  text: string;
  html: string;
}

/** Health of one measure against plan 8.2. "review" is the unsubscribe rule: no pause, but look at topic and frequency. */
export type Health = 'target' | 'watch' | 'stop' | 'review' | 'n/a';

interface Rates {
  bounce: number | null;
  complaint: number | null;
  unsubscribe: number | null;
  click: number | null;
}

interface CampaignRow {
  campaign: Campaign;
  stats: CampaignStats;
  rates: Rates;
  health: { bounces: Health; complaints: Health; unsubscribes: Health };
}

interface ReportData {
  from: Date;
  to: Date;
  rows: CampaignRow[];
  audience: ReturnType<Store['audienceSummary']>;
  suppressions: Record<SuppressionReason, number>;
  stopped: ReturnType<Store['sendingStopped']>;
  pending: Campaign[];
  expired: Campaign[];
  blocked: Campaign[];
  aiCostUsd: number;
  aiCalls: number;
  status: 'OK' | 'WATCH' | 'REVIEW' | 'STOP';
}

const DAY_MS = 86_400_000;
const UNSUBSCRIBE_WATCH = 0.005;
const UNSUBSCRIBE_REVIEW = 0.01;
const REASON_LABELS: Record<SuppressionReason, string> = {
  unsubscribed: 'unsubscribed',
  hard_bounce: 'hard bounce',
  complaint: 'complaint',
  manual: 'added by hand',
  remove_me_reply: '"remove me" reply',
  erased: 'data erased',
};

/**
 * The Monday report (plan 8.1-8.2), built straight from the store: last week's emails with their
 * rates and limits, the audience, the "do not email" list, approvals waiting and the AI cost.
 */
export function buildWeeklyReport(store: Store, cfg: Config, now: Date): WeeklyReport {
  const data = collect(store, cfg, now);
  const tz = cfg.schedule.timezone;
  const subject = `[emailagent] Outreach report, ${shortDay(data.from, tz)} to ${shortDay(data.to, tz)}: ${data.status}`;
  return { subject, text: renderText(data, cfg), html: renderHtml(data, cfg, subject) };
}

/** Builds the report and emails it to REPORT_EMAILS. Throws only if no one could be sent it. */
export async function sendWeeklyReport(deps: { store: Store; cfg: Config; transport: Transport; now?: Date }): Promise<WeeklyReport> {
  const { cfg } = deps;
  const report = buildWeeklyReport(deps.store, cfg, deps.now ?? new Date());
  let delivered = 0;
  for (const to of cfg.people.reportTo) {
    try {
      await deps.transport.send({ from: cfg.mail.from, to, replyTo: null, subject: report.subject, html: report.html, text: report.text, headers: {} });
      delivered += 1;
    } catch (err) {
      const e = toTransportError(err);
      log.error('weekly report not sent', { responseCode: e.responseCode, permanent: e.permanent });
    }
  }
  deps.store.audit('system', 'report.weekly', null, { delivered, total: cfg.people.reportTo.length });
  if (delivered === 0 && cfg.people.reportTo.length > 0) throw new Error('The weekly report could not be sent to anyone');
  return report;
}

// ---------------------------------------------------------------------------
// Numbers
// ---------------------------------------------------------------------------

function collect(store: Store, cfg: Config, now: Date): ReportData {
  const from = new Date(now.getTime() - 7 * DAY_MS);
  const inWeek = (iso: string | null): boolean => iso !== null && Date.parse(iso) >= from.getTime() && Date.parse(iso) <= now.getTime();
  const rows = weekCampaigns(store, from, now, inWeek).map((campaign) => campaignRow(store, cfg, campaign));
  const stopped = store.sendingStopped();
  const ai = aiCost(store, from);
  const changedThisWeek = (c: Campaign): boolean => inWeek(c.updatedAt);
  return {
    from,
    to: now,
    rows,
    audience: store.audienceSummary(),
    suppressions: store.suppressionCounts(),
    stopped,
    pending: store.listCampaigns({ status: ['pending_approval'], limit: 50 }).sort((a, b) => a.id - b.id),
    expired: store.listCampaigns({ status: ['expired'], limit: 50 }).filter(changedThisWeek),
    blocked: store.listCampaigns({ status: ['blocked'], limit: 50 }).filter(changedThisWeek),
    aiCostUsd: ai.costUsd,
    aiCalls: ai.calls,
    status: overallStatus(rows, stopped.stopped),
  };
}

/**
 * The campaigns behind "emails in the last 7 days": every campaign that sent an email in the week,
 * whatever its status now (one cancelled half way through included), plus those still sending or
 * paused and those that finished in the week.
 */
function weekCampaigns(store: Store, from: Date, now: Date, inWeek: (iso: string | null) => boolean): Campaign[] {
  const ids = new Set(store.campaignIdsSentBetween(from.toISOString(), now.toISOString()));
  for (const c of store.listCampaigns({ status: ['sending', 'paused', 'sent'], limit: 500 })) {
    if (c.status !== 'sent' || inWeek(c.sentAt)) ids.add(c.id);
  }
  return [...ids]
    .sort((a, b) => a - b)
    .map((id) => store.getCampaign(id))
    .filter((c): c is Campaign => c !== null);
}

function campaignRow(store: Store, cfg: Config, campaign: Campaign): CampaignRow {
  const stats = store.campaignStats(campaign.id);
  const rate = (n: number): number | null => (stats.sent > 0 ? n / stats.sent : null);
  const rates: Rates = {
    bounce: rate(stats.hardBounces),
    complaint: rate(stats.complaints),
    unsubscribe: rate(stats.unsubscribes),
    click: rate(stats.uniqueClicks),
  };
  return {
    campaign,
    stats,
    rates,
    health: {
      bounces: limitHealth(rates.bounce, cfg.rules.hardBouncePauseRate),
      complaints: limitHealth(rates.complaint, cfg.rules.complaintPauseRate),
      unsubscribes: unsubscribeHealth(rates.unsubscribe),
    },
  };
}

/** Under half the stop limit is on target (1% bounces, 0.05% complaints by default); from there to the limit, watch. */
function limitHealth(rate: number | null, stopAt: number): Health {
  if (rate === null) return 'n/a';
  if (rate >= stopAt) return 'stop';
  if (rate >= stopAt / 2) return 'watch';
  return 'target';
}

function unsubscribeHealth(rate: number | null): Health {
  if (rate === null) return 'n/a';
  if (rate > UNSUBSCRIBE_REVIEW) return 'review';
  if (rate >= UNSUBSCRIBE_WATCH) return 'watch';
  return 'target';
}

function overallStatus(rows: CampaignRow[], stopped: boolean): ReportData['status'] {
  const all = rows.flatMap((r) => [r.health.bounces, r.health.complaints, r.health.unsubscribes]);
  if (stopped || all.includes('stop')) return 'STOP';
  if (all.includes('review')) return 'REVIEW';
  if (all.includes('watch')) return 'WATCH';
  return 'OK';
}

/**
 * AI spend since `from`. Store has no method for spend over a period, so this is one read-only
 * query on its connection.
 */
function aiCost(store: Store, from: Date): { costUsd: number; calls: number } {
  const row = store.db
    .prepare('SELECT COALESCE(SUM(cost_usd), 0) AS cost, COUNT(*) AS calls FROM llm_calls WHERE created_at >= ?')
    .get(from.toISOString()) as { cost: unknown; calls: unknown } | undefined;
  return { costUsd: Number(row?.cost ?? 0) || 0, calls: Number(row?.calls ?? 0) || 0 };
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

function renderText(d: ReportData, cfg: Config): string {
  const tz = cfg.schedule.timezone;
  const lines: string[] = [
    `Outreach report, ${shortDay(d.from, tz)} to ${shortDay(d.to, tz)}`,
    '',
    `Status: ${d.status}. ${statusLine(d)}`,
    `Sending: ${d.stopped.stopped ? `STOPPED${d.stopped.at ? ` since ${when(d.stopped.at, tz)}` : ''}. Reason: ${d.stopped.reason ?? 'not given'}. A person must restart it with a note.` : 'running.'}`,
    '',
    'EMAILS IN THE LAST 7 DAYS',
  ];
  if (d.rows.length === 0) lines.push('No emails went out in the last 7 days.');
  for (const row of d.rows) lines.push('', ...campaignLines(row, cfg));
  lines.push('', 'WAITING FOR APPROVAL');
  if (d.pending.length === 0) lines.push('Nothing is waiting.');
  for (const c of d.pending) {
    lines.push(`#${c.id} ${c.featureId} to ${segmentLabel(cfg, c.segment)}: "${c.subject}"${c.expiresAt ? `, expires ${when(c.expiresAt, tz)}` : ''}`);
  }
  lines.push('', 'ISSUES THIS WEEK');
  const issues = issueLines(d);
  lines.push(...(issues.length > 0 ? issues : ['None.']));
  lines.push('', 'AUDIENCE (can be emailed now)');
  if (d.audience.length === 0) lines.push('No contacts yet.');
  for (const a of d.audience) {
    lines.push(`${segmentLabel(cfg, a.segment)}: ${a.sendable} of ${a.total} contacts (${a.none} without consent, ${a.withdrawn} withdrawn)`);
  }
  const listTotal = Object.values(d.suppressions).reduce((sum, n) => sum + n, 0);
  lines.push(
    '',
    `DO-NOT-EMAIL LIST: ${listTotal} in total`,
    reasonList(d.suppressions),
    '',
    `AI COST THIS WEEK: ${rupees(d.aiCostUsd * cfg.llm.usdInr)} (US$${d.aiCostUsd.toFixed(2)} at ₹${cfg.llm.usdInr} per US$, ${d.aiCalls} calls)`,
    '',
    limitsLine(cfg),
    '',
  );
  return lines.join('\n');
}

function campaignLines(row: CampaignRow, cfg: Config): string[] {
  const { campaign: c, stats: s, rates: r, health: h } = row;
  const unsent = s.queued === 0 ? '' : c.status === 'cancelled' ? `, never sent ${s.queued}` : `, still queued ${s.queued}`;
  return [
    `#${c.id} ${c.featureId} to ${segmentLabel(cfg, c.segment)} (${stateText(c, cfg.schedule.timezone)})`,
    `  Subject: ${c.subject}`,
    `  Sent ${s.sent}, failed ${s.failed}, skipped ${s.skipped}${unsent}`,
    `  Hard bounces ${s.hardBounces} (${pct(r.bounce, 1)}, ${h.bounces})`,
    `  Complaints ${s.complaints} (${pct(r.complaint, 2)}, ${h.complaints})`,
    `  Unsubscribes ${s.unsubscribes} (${pct(r.unsubscribe, 1)}, ${h.unsubscribes})`,
    `  Clicks ${s.clicks}, unique ${s.uniqueClicks} (${pct(r.click, 1)} of sent)`,
  ];
}

function stateText(c: Campaign, timezone: string): string {
  if (c.status === 'sent') return `sent ${c.sentAt ? when(c.sentAt, timezone) : ''}`.trim();
  if (c.status === 'paused') return `PAUSED: ${c.pausedReason ?? 'no reason given'}`;
  if (c.status === 'cancelled') return `CANCELLED: ${c.decisionNote ?? 'no note given'}`;
  return c.status === 'sending' ? 'still sending' : c.status;
}

function statusLine(d: ReportData): string {
  if (d.status === 'STOP') return d.stopped.stopped ? 'All sending is stopped.' : 'A send crossed a stop limit and paused itself.';
  if (d.status === 'REVIEW') return 'Unsubscribes went over 1%: review the topic and frequency before the next send.';
  if (d.status === 'WATCH') return 'A rate is close to its limit.';
  return d.rows.length === 0 ? 'Nothing was sent this week.' : 'All limits are on target.';
}

function issueLines(d: ReportData): string[] {
  const out: string[] = [];
  for (const row of d.rows) {
    const c = row.campaign;
    if (c.status === 'paused') out.push(`Campaign #${c.id} is paused: ${c.pausedReason ?? 'no reason given'}`);
    if (c.status === 'cancelled') out.push(`Campaign #${c.id} was cancelled after ${row.stats.sent} email${row.stats.sent === 1 ? '' : 's'} went out: ${c.decisionNote ?? 'no note given'}`);
  }
  if (d.expired.length > 0) out.push(`${d.expired.length} approval request${d.expired.length === 1 ? '' : 's'} expired: ${d.expired.map((c) => `#${c.id}`).join(', ')}`);
  if (d.blocked.length > 0) out.push(`${d.blocked.length} draft${d.blocked.length === 1 ? '' : 's'} blocked by QA: ${d.blocked.map((c) => `#${c.id}`).join(', ')}`);
  return out;
}

function limitsLine(cfg: Config): string {
  const r = cfg.rules;
  return `Limits: hard bounces under ${plain(r.hardBouncePauseRate / 2)} on target, ${plain(r.hardBouncePauseRate)} or more pauses the send; complaints under ${plain(r.complaintPauseRate / 2)} on target, ${plain(r.complaintPauseRate)} or more stops all sending; unsubscribes over 1% mean "review the topic and frequency".`;
}

function reasonList(counts: Record<SuppressionReason, number>): string {
  return (Object.keys(REASON_LABELS) as SuppressionReason[]).map((k) => `${REASON_LABELS[k]} ${counts[k]}`).join(', ');
}

// ---------------------------------------------------------------------------
// HTML (simple; every value escaped)
// ---------------------------------------------------------------------------

function renderHtml(d: ReportData, cfg: Config, subject: string): string {
  const e = escapeHtml;
  const tz = cfg.schedule.timezone;
  const th = (t: string): string => `<th style="text-align:left;padding:4px 8px;border-bottom:1px solid #ddd;">${e(t)}</th>`;
  const td = (t: string): string => `<td style="padding:4px 8px;border-bottom:1px solid #eee;vertical-align:top;">${e(t)}</td>`;
  const rows = d.rows
    .map((row) => {
      const { campaign: c, stats: s, rates: r, health: h } = row;
      return `<tr>${[
        `#${c.id} ${c.featureId}`,
        segmentLabel(cfg, c.segment),
        c.status,
        String(s.sent),
        `${s.hardBounces} (${pct(r.bounce, 1)}, ${h.bounces})`,
        `${s.complaints} (${pct(r.complaint, 2)}, ${h.complaints})`,
        `${s.unsubscribes} (${pct(r.unsubscribe, 1)}, ${h.unsubscribes})`,
        `${s.uniqueClicks} / ${s.clicks}`,
      ]
        .map(td)
        .join('')}</tr>`;
    })
    .join('\n');
  const table = d.rows.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;">\n<tr>${['Email', 'Audience', 'Status', 'Sent', 'Hard bounces', 'Complaints', 'Unsubscribes', 'Clicks (unique / all)'].map(th).join('')}</tr>\n${rows}\n</table>`
    : `<p>${e('No emails went out in the last 7 days.')}</p>`;
  const list = (items: string[]): string => (items.length ? `<ul>${items.map((i) => `<li>${e(i)}</li>`).join('')}</ul>` : `<p>${e('None.')}</p>`);
  const pending = d.pending.map((c) => `#${c.id} ${c.featureId} to ${segmentLabel(cfg, c.segment)}: "${c.subject}"${c.expiresAt ? `, expires ${when(c.expiresAt, tz)}` : ''}`);
  const audience = d.audience.map((a) => `${segmentLabel(cfg, a.segment)}: ${a.sendable} of ${a.total} contacts can be emailed`);
  const listTotal = Object.values(d.suppressions).reduce((sum, n) => sum + n, 0);
  const sending = d.stopped.stopped ? `STOPPED. Reason: ${d.stopped.reason ?? 'not given'}. A person must restart it with a note.` : 'running.';
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${e(subject)}</title></head>
<body style="margin:0;padding:16px;font-family:-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;font-size:15px;line-height:22px;color:#1f2328;background-color:#ffffff;">
<h1 style="font-size:20px;margin:0 0 8px 0;">${e(`Outreach report, ${shortDay(d.from, tz)} to ${shortDay(d.to, tz)}`)}</h1>
<p><strong>${e(`Status: ${d.status}.`)}</strong> ${e(statusLine(d))}</p>
<p>${e(`Sending: ${sending}`)}</p>
<h2 style="font-size:17px;">Emails in the last 7 days</h2>
${table}
<h2 style="font-size:17px;">Waiting for approval</h2>
${list(pending)}
<h2 style="font-size:17px;">Issues this week</h2>
${list(issueLines(d))}
<h2 style="font-size:17px;">Audience</h2>
${list(audience)}
<h2 style="font-size:17px;">${e(`Do-not-email list: ${listTotal} in total`)}</h2>
<p>${e(reasonList(d.suppressions))}</p>
<h2 style="font-size:17px;">AI cost this week</h2>
<p>${e(`${rupees(d.aiCostUsd * cfg.llm.usdInr)} (US$${d.aiCostUsd.toFixed(2)}, ${d.aiCalls} calls)`)}</p>
<p style="color:#5f6368;font-size:13px;">${e(limitsLine(cfg))}</p>
</body>
</html>
`;
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

function pct(rate: number | null, digits: number): string {
  return rate === null ? 'n/a' : `${(rate * 100).toFixed(digits)}%`;
}

function plain(rate: number): string {
  return `${Number((rate * 100).toFixed(3))}%`;
}

function rupees(amount: number): string {
  return `₹${amount.toFixed(2)}`;
}

function shortDay(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: timezone, day: 'numeric', month: 'short', year: 'numeric' })
    .format(date)
    .replace('Sept', 'Sep');
}

function when(iso: string, timezone: string): string {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? iso : formatLocal(new Date(ms), timezone);
}

function segmentLabel(cfg: Config, segment: string): string {
  return cfg.segments.find((s) => s.id === segment)?.label ?? segment;
}
