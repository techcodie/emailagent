/**
 * Server-rendered pages: approval, unsubscribe, simple messages and the admin page.
 * Plain HTML with inline CSS, readable on a phone, no scripts and no external files.
 * Every value from the database, the config or a request is escaped here.
 */
import { escapeHtml as e } from '../email/render.js';
import type { AudienceRow, AuditEntry, Campaign, CampaignStats, ClaimLink, Fact, QaIssue, QaResult } from '../types.js';

/*
 * Phone-first: nothing may be wider than the screen (down to 320 px), so the page never scrolls sideways.
 * Previews shrink to fit, wide tables scroll inside their own box, and buttons and fields are at least
 * 44 px tall. Nothing moves: no transitions or animations, so a button stays put when it is tapped.
 */
const STYLE = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
body { margin: 0; font: 16px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; color: #1f2328; background: #f6f7f9; }
main { max-width: 760px; min-width: 0; margin: 0 auto; padding: 16px; overflow-wrap: anywhere; }
h1 { font-size: 22px; line-height: 1.3; margin: 8px 0 16px; }
h2 { font-size: 18px; margin: 0 0 8px; }
p { margin: 0 0 10px; }
.card { background: #fff; border: 1px solid #d8dee4; border-radius: 8px; padding: 16px; margin: 0 0 16px; overflow-wrap: anywhere; }
.ok { border-left: 5px solid #1a7f37; }
.error { border-left: 5px solid #cf222e; }
.muted { color: #57606a; font-size: 14px; }
dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 4px 12px; margin: 0; }
dt { font-weight: 600; }
dd { margin: 0; }
ul { margin: 0; padding-left: 20px; }
li { margin: 0 0 6px; }
blockquote { margin: 4px 0 0; padding-left: 10px; border-left: 3px solid #d0d7de; color: #57606a; }
table { border-collapse: collapse; width: 100%; font-size: 14px; }
th, td { text-align: left; vertical-align: top; padding: 6px 8px; border-bottom: 1px solid #eaeef2; }
th { overflow-wrap: normal; }
.scroll { overflow-x: auto; }
.badge { display: inline-block; min-width: 44px; text-align: center; padding: 0 6px; border-radius: 4px; font-size: 13px; font-weight: 600; }
.b-block, .b-STOP { background: #ffebe9; color: #a40e26; }
.b-fix { background: #fff1e5; color: #953800; }
.b-warn, .b-WATCH { background: #fff8c5; color: #7d4e00; }
.b-info { background: #ddf4ff; color: #0550ae; }
.b-pass, .b-OK { background: #dafbe1; color: #116329; }
.previews { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; min-width: 0; }
figure { margin: 0; min-width: 0; }
figcaption { font-size: 14px; color: #57606a; margin-bottom: 4px; }
iframe { display: block; width: 100%; max-width: 100%; border: 1px solid #d0d7de; border-radius: 6px; background: #fff; }
label { display: block; font-weight: 600; margin: 8px 0 4px; }
input[type=text], textarea { display: block; width: 100%; max-width: 100%; min-height: 44px; font: inherit; padding: 8px; border: 1px solid #d0d7de; border-radius: 6px; }
textarea { min-height: 96px; resize: vertical; }
button { display: inline-block; min-height: 48px; min-width: 44px; max-width: 100%; font: inherit; font-weight: 600; margin-top: 12px; padding: 12px 20px; border-radius: 6px; border: 1px solid transparent; cursor: pointer; touch-action: manipulation; transition: none; animation: none; }
.go { background: #1a7f37; color: #fff; }
.stop { background: #fff; color: #a40e26; border-color: #a40e26; }
.plain { background: #f6f8fa; color: #1f2328; border-color: #d0d7de; }
@media (max-width: 520px) {
  main { padding: 12px; }
  .card { padding: 14px; }
  dl { grid-template-columns: minmax(0, 1fr); }
  dt { margin-top: 6px; }
  button { display: block; width: 100%; }
}
@media (max-width: 440px) { .preview-wide { display: none; } }
@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation: none !important; transition: none !important; scroll-behavior: auto !important; }
}
@media (prefers-color-scheme: dark) {
  body { background: #0d1117; color: #e6edf3; }
  .card { background: #161b22; border-color: #30363d; }
  .muted, figcaption, blockquote { color: #9198a1; }
  th, td { border-color: #30363d; }
  input[type=text], textarea { background: #0d1117; color: #e6edf3; border-color: #30363d; }
  .plain, .stop { background: #21262d; }
}
`;

/** One full page. `title` and `body` are already safe: callers escape what they put in. */
function layout(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${e(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

function card(html: string, tone: 'ok' | 'error' | null = null): string {
  return `<section class="card${tone ? ` ${tone}` : ''}">${html}</section>`;
}

function paragraphs(lines: readonly string[]): string {
  return lines.map((line) => `<p>${e(line)}</p>`).join('\n');
}

function badge(text: string): string {
  return `<span class="badge b-${e(text)}">${e(text)}</span>`;
}

function definitions(rows: ReadonlyArray<readonly [string, string]>): string {
  return `<dl>${rows.map(([k, v]) => `<dt>${e(k)}</dt><dd>${e(v)}</dd>`).join('')}</dl>`;
}

/** A short page with a heading and a few lines of text. */
export function messagePage(title: string, lines: readonly string[], tone: 'ok' | 'error' | null = null): string {
  return layout(title, `<h1>${e(title)}</h1>\n${card(paragraphs(lines), tone)}`);
}

export function notFoundPage(): string {
  return messagePage('Page not found', ['There is nothing at this address.'], 'error');
}

// ---------------------------------------------------------------------------
// Email preview, QA and facts (approval and admin pages)
// ---------------------------------------------------------------------------

export interface EmailPreview {
  subject: string;
  preheader: string;
  /** The whole email HTML; it is shown in sandboxed frames and never run as part of this page. */
  html: string;
  linkUrl: string;
}

/**
 * The email at phone and desktop width, in sandboxed frames with no scripts, forms or navigation.
 * Each frame is its design width (plus its 1 px borders) where there is room and shrinks on a smaller
 * screen, so the page never scrolls sideways. On a phone the computer frame would only repeat the
 * phone frame at the same width, so it is hidden there.
 */
function previewSection(p: EmailPreview): string {
  const frame = (title: string, width: number): string =>
    `<iframe title="${e(title)}" sandbox="" referrerpolicy="no-referrer" width="${width}" height="760" style="width:100%;max-width:${width + 2}px" srcdoc="${e(p.html)}"></iframe>`;
  return card(`<h2>The email</h2>
${definitions([
  ['Subject', p.subject],
  ['Preview line', p.preheader],
  ['The one link goes to', p.linkUrl],
])}
<p class="muted">Shown with a sample reader, "Priya". Each person gets their own name and their own unsubscribe link.</p>
<div class="previews">
<figure><figcaption>Phone, 375 px</figcaption>${frame('The email on a phone', 375)}</figure>
<figure class="preview-wide"><figcaption>Computer, 600 px</figcaption>${frame('The email on a computer', 600)}</figure>
</div>`);
}

const LEVEL_ORDER: Record<string, number> = { block: 0, fix: 1, warn: 2, info: 3 };

/** Why there was no AI review, naming who actually wrote the draft. */
export function noAiReviewText(writer: string): string {
  if (writer === 'offline-template') {
    return 'No AI review: the offline template wrote this draft from the fact sentences, so only the code checks ran.';
  }
  if (writer === 'mcp-client') {
    return 'No AI review: an MCP client wrote this draft and this server has no AI model, so only the code checks ran. They required every sentence to rest on a fact checked against the page.';
  }
  if (writer === 'person') return 'No AI review: a person edited this draft and this server has no AI model, so only the code checks ran.';
  return `No AI review ran for this draft (written by ${writer}), so only the code checks ran.`;
}

function qaSection(qa: QaResult, writer: string): string {
  const checks = [...qa.checks].sort((a, b) => (LEVEL_ORDER[a.level] ?? 9) - (LEVEL_ORDER[b.level] ?? 9));
  const item = (c: QaIssue): string => `<li>${badge(c.level)} ${e(c.message)} <span class="muted">(${e(c.code)})</span></li>`;
  const ai = qa.ai
    ? `<p>AI review by ${e(qa.ai.model)}: ${badge(qa.ai.verdict)}</p>${
        qa.ai.issues.length > 0 ? `<ul>${qa.ai.issues.map((i) => `<li>${e(i)}</li>`).join('')}</ul>` : '<p class="muted">No notes.</p>'
      }`
    : `<p class="muted">${e(noAiReviewText(writer))}</p>`;
  return card(`<h2>QA check: ${badge(qa.verdict)}</h2>
${checks.length > 0 ? `<ul>${checks.map(item).join('')}</ul>` : '<p>The code checks found nothing.</p>'}
${ai}`);
}

function factsSection(facts: readonly Fact[], claimMap: readonly ClaimLink[]): string {
  const factItems = facts
    .map((f) => `<li><strong>${e(f.id)}</strong> ${e(f.fact)}<blockquote>From the page: “${e(f.quote)}”</blockquote></li>`)
    .join('');
  const claimRows = claimMap
    .map((c) => `<tr><td>${e(c.sentence)}</td><td>${e(c.factIds.join(', ') || 'none')}</td></tr>`)
    .join('');
  return card(`<h2>Facts used (${facts.length})</h2>
<p class="muted">Every quote was checked word for word against the feature page.</p>
${factItems ? `<ul>${factItems}</ul>` : '<p>No facts.</p>'}
<h2 style="margin-top:16px">Which fact backs which sentence</h2>
${claimRows ? `<div class="scroll"><table><tr><th>Sentence</th><th>Facts</th></tr>${claimRows}</table></div>` : '<p>No claim map.</p>'}`);
}

// ---------------------------------------------------------------------------
// Approval
// ---------------------------------------------------------------------------

export interface ApprovalView {
  platformName: string;
  campaignId: number;
  feature: string;
  segment: string;
  recipients: number;
  minDaysBetweenEmails: number;
  startsAt: string | null;
  /** The first sending day: wave 1, then wave 2 (`rest`) after the check, up to the day's cap; `later` people go on later days. */
  waves: { first: number; rest: number; later: number; firstPercent: number; gapMinutes: number; dailyCap: number };
  limits: { hardBounce: string; complaint: string };
  expiresAt: string | null;
  preview: EmailPreview;
  qa: QaResult;
  /** Who wrote the draft: the offline template, a model name, "mcp-client" or "person". */
  writer: string;
  facts: readonly Fact[];
  claimMap: readonly ClaimLink[];
  /** Path the forms post to. */
  action: string;
  error: string | null;
}

function wavePlan(v: ApprovalView): string {
  if (v.recipients === 0) return 'Nobody in this group can be emailed right now, so approving would fail.';
  const w = v.waves;
  const first = `Wave 1: the ${w.first} most recently active (${w.firstPercent}%) at the send slot.`;
  const rest =
    w.rest > 0
      ? ` Wave 2: the other ${w.rest}, ${w.gapMinutes} minutes later, only if hard bounces stay under ${v.limits.hardBounce} and complaints under ${v.limits.complaint}.`
      : '';
  const later =
    w.later > 0
      ? ` At most ${w.dailyCap} emails go out that day; the other ${w.later} continue at the next send slots, and each sending day again starts with ${w.firstPercent}% and the check.`
      : ` At most ${w.dailyCap} emails go out that day.`;
  return `${first}${rest}${later}`;
}

export function approvalPage(v: ApprovalView): string {
  const summary = card(`<h2>What you are approving</h2>
${definitions([
  ['Feature', v.feature],
  ['Goes to', v.segment],
  ['People now', `${v.recipients} (consent given, not on the "do not email" list, not emailed in the last ${v.minDaysBetweenEmails} days)`],
  ['Sending starts', v.startsAt ?? 'no send slot is scheduled (check SEND_SLOTS_CRON)'],
  ['How it goes out', wavePlan(v)],
  ['This link works until', v.expiresAt ?? 'no expiry set'],
])}`);
  const forms = `${card(`<h2>Approve</h2>
<p>Approving locks this exact email. Nothing is sent before the send slot, and any later edit needs a new approval.</p>
<form method="post" action="${e(v.action)}">
<input type="hidden" name="action" value="approve">
<label for="approve-note">Note (optional)</label>
<textarea id="approve-note" name="note" maxlength="1000"></textarea>
<button type="submit" class="go">Approve and schedule</button>
</form>`)}
${card(`<h2>Reject</h2>
<form method="post" action="${e(v.action)}">
<input type="hidden" name="action" value="reject">
<label for="reject-note">Why? (required; the team sees this note)</label>
<textarea id="reject-note" name="note" maxlength="1000" required></textarea>
<button type="submit" class="stop">Reject</button>
</form>`)}`;
  const error = v.error ? card(paragraphs([v.error]), 'error') : '';
  const body = `<h1>Approve this email? <span class="muted">${e(v.platformName)}, campaign #${v.campaignId}</span></h1>
${error}
${summary}
${previewSection(v.preview)}
${qaSection(v.qa, v.writer)}
${factsSection(v.facts, v.claimMap)}
${forms}`;
  return layout(`Approve campaign #${v.campaignId}`, body);
}

export function approvedPage(v: { campaignId: number; startsAt: string; recipients: number; first: number; rest: number; gapMinutes: number }): string {
  const lines = [
    `Campaign #${v.campaignId} is approved and locked.`,
    `Sending starts ${v.startsAt}: wave 1 goes to ${v.first} ${v.first === 1 ? 'person' : 'people'}${
      v.rest > 0 ? `; the other ${v.rest} follow after the ${v.gapMinutes}-minute bounce and complaint check, within each sending day's limit` : ''
    }.`,
    'You can close this page.',
  ];
  return messagePage('Approved', lines, 'ok');
}

export function rejectedPage(campaignId: number): string {
  return messagePage('Rejected', [`Campaign #${campaignId} was rejected and will not be sent. Your note was saved for the team.`], 'ok');
}

// ---------------------------------------------------------------------------
// Unsubscribe
// ---------------------------------------------------------------------------

export function unsubscribeConfirmPage(v: { platformName: string; maskedEmail: string; action: string }): string {
  const body = `<h1>Unsubscribe</h1>
${card(`<p>Stop feature emails from ${e(v.platformName)} to <strong>${e(v.maskedEmail)}</strong>?</p>
<form method="post" action="${e(v.action)}">
<input type="hidden" name="source" value="page">
<button type="submit" class="go">Unsubscribe</button>
</form>`)}`;
  return layout('Unsubscribe', body);
}

export function unsubscribedPage(v: { platformName: string; maskedEmail: string; already: boolean; privacyEmail: string }): string {
  return messagePage(
    'You are unsubscribed',
    [
      v.already
        ? `${v.maskedEmail} was already unsubscribed. You will get no more feature emails from ${v.platformName}.`
        : `${v.maskedEmail} will get no more feature emails from ${v.platformName}.`,
      `If this was a mistake, or you have a question about your data, write to ${v.privacyEmail}.`,
    ],
    'ok',
  );
}

export function unsubscribeInvalidPage(v: { platformName: string; privacyEmail: string }): string {
  return messagePage(
    'This link does not work',
    [
      'This unsubscribe link is not valid. It may have been cut short when it was copied.',
      `To stop feature emails from ${v.platformName}, write to ${v.privacyEmail} and we will remove you.`,
    ],
    'error',
  );
}

export function unsubscribePreviewPage(platformName: string): string {
  return messagePage('This is a preview', [
    `This is the unsubscribe link of a preview or test email from ${platformName}.`,
    'Nothing was changed: real emails carry a personal unsubscribe link instead.',
  ]);
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------

export interface AdminHomeView {
  platformName: string;
  stopped: { stopped: boolean; reason: string | null; at: string | null };
  campaigns: ReadonlyArray<{ campaign: Campaign; stats: CampaignStats; created: string }>;
  audience: readonly AudienceRow[];
  suppressions: Readonly<Record<string, number>>;
  settings: Readonly<Record<string, string>>;
  flash: string | null;
  error: string | null;
}

function nameField(id: string): string {
  return `<label for="${id}">Your name (for the audit log)</label><input type="text" id="${id}" name="name" maxlength="80" required>`;
}

function sendingSection(v: AdminHomeView): string {
  if (v.stopped.stopped) {
    return card(
      `<h2>Sending is stopped ${badge('STOP')}</h2>
${paragraphs([`Since ${v.stopped.at ?? 'unknown'}. Reason: ${v.stopped.reason ?? 'not given'}.`, 'Only a person can restart sending, with a note.'])}
<form method="post" action="/admin/resume">
${nameField('resume-name')}
<label for="resume-note">What did you check? (required)</label>
<textarea id="resume-note" name="note" maxlength="1000" required></textarea>
<button type="submit" class="go">Restart sending</button>
</form>`,
      'error',
    );
  }
  return card(`<h2>Sending is running ${badge('OK')}</h2>
<p>"Stop all sending" pauses every send at once. Nothing goes out until a person restarts it with a note.</p>
<form method="post" action="/admin/stop">
${nameField('stop-name')}
<label for="stop-reason">Why? (required)</label>
<textarea id="stop-reason" name="reason" maxlength="1000" required></textarea>
<button type="submit" class="stop">Stop all sending</button>
</form>`);
}

export function adminHomePage(v: AdminHomeView): string {
  const rows = v.campaigns
    .map(
      ({ campaign: c, stats: s, created }) =>
        `<tr><td><a href="/admin/campaigns/${c.id}">#${c.id}</a></td><td>${e(c.status)}</td><td>${e(c.featureId)}</td><td>${e(c.segment)}</td><td>${e(c.subject)}</td><td>${s.sent} / ${s.total}</td><td>${e(created)}</td></tr>`,
    )
    .join('');
  const audience = v.audience
    .map((a) => `<tr><td>${e(a.segment)}</td><td>${a.sendable}</td><td>${a.granted}</td><td>${a.none}</td><td>${a.withdrawn}</td><td>${a.suppressed}</td><td>${a.total}</td></tr>`)
    .join('');
  const list = Object.entries(v.suppressions).map(([reason, n]) => [reason, String(n)] as const);
  const body = `<h1>${e(v.platformName)}: outreach admin</h1>
${v.flash ? card(paragraphs([v.flash]), 'ok') : ''}
${v.error ? card(paragraphs([v.error]), 'error') : ''}
${sendingSection(v)}
${card(`<h2>Campaigns</h2>${
    rows
      ? `<div class="scroll"><table><tr><th>#</th><th>Status</th><th>Feature</th><th>Group</th><th>Subject</th><th>Sent / total</th><th>Created</th></tr>${rows}</table></div>`
      : '<p>No campaigns yet.</p>'
  }`)}
${card(`<h2>Audience</h2>${
    audience
      ? `<div class="scroll"><table><tr><th>Group</th><th>Can be emailed</th><th>Consent</th><th>No consent</th><th>Withdrawn</th><th>Do not email</th><th>Total</th></tr>${audience}</table></div>`
      : '<p>No contacts yet.</p>'
  }`)}
${card(`<h2>"Do not email" list</h2>${definitions(list)}`)}
${card(`<h2>Settings</h2>${definitions(Object.entries(v.settings))}`)}`;
  return layout('Outreach admin', body);
}

export interface AdminCampaignView {
  campaign: Campaign;
  stats: CampaignStats;
  details: ReadonlyArray<readonly [string, string]>;
  preview: EmailPreview;
  audit: readonly AuditEntry[];
  actions: { pause: boolean; resume: boolean; cancel: boolean };
  flash: string | null;
  error: string | null;
}

function actionForm(path: string, title: string, field: 'reason' | 'note', label: string, button: string, style: 'go' | 'stop' | 'plain'): string {
  return `<form method="post" action="${e(path)}">
<h2>${e(title)}</h2>
${nameField(`${field}-${title.toLowerCase().replace(/\W+/g, '-')}`)}
<label>${e(label)}<textarea name="${field}" maxlength="1000" required></textarea></label>
<button type="submit" class="${style}">${e(button)}</button>
</form>`;
}

export function adminCampaignPage(v: AdminCampaignView): string {
  const c = v.campaign;
  const s = v.stats;
  const base = `/admin/campaigns/${c.id}`;
  const forms = [
    v.actions.pause ? actionForm(`${base}/pause`, 'Pause', 'reason', 'Why? (required)', 'Pause this campaign', 'stop') : '',
    v.actions.resume ? actionForm(`${base}/resume`, 'Resume', 'note', 'What did you check? (required)', 'Resume sending', 'go') : '',
    v.actions.cancel ? actionForm(`${base}/cancel`, 'Cancel', 'note', 'Why? (required)', 'Cancel this campaign', 'plain') : '',
  ].filter(Boolean);
  const audit = v.audit
    .map((a) => `<tr><td>${e(a.createdAt)}</td><td>${e(a.actor)}</td><td>${e(a.action)}</td><td>${e(shortJson(a.detail))}</td></tr>`)
    .join('');
  const body = `<p><a href="/admin">Back to the admin page</a></p>
<h1>Campaign #${c.id} ${badge(c.status)}</h1>
${v.flash ? card(paragraphs([v.flash]), 'ok') : ''}
${v.error ? card(paragraphs([v.error]), 'error') : ''}
${card(`<h2>Details</h2>${definitions(v.details)}`)}
${card(`<h2>Results</h2>${definitions([
    ['Recipients', String(s.total)],
    ['Sent', String(s.sent)],
    ['Waiting', String(s.queued)],
    ['Failed', String(s.failed)],
    ['Skipped', String(s.skipped)],
    ['Hard bounces', String(s.hardBounces)],
    ['Complaints', String(s.complaints)],
    ['Unsubscribes', String(s.unsubscribes)],
    ['Clicks (people)', `${s.clicks} (${s.uniqueClicks})`],
  ])}`)}
${forms.length > 0 ? card(forms.join('<hr>')) : ''}
${previewSection(v.preview)}
${qaSection(c.qa, c.writer)}
${factsSection(c.facts, c.claimMap)}
${card(`<h2>Audit log</h2>${
    audit ? `<div class="scroll"><table><tr><th>When (UTC)</th><th>Who</th><th>What</th><th>Detail</th></tr>${audit}</table></div>` : '<p>No entries.</p>'
  }`)}`;
  return layout(`Campaign #${c.id}`, body);
}

function shortJson(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = JSON.stringify(value);
  return text.length > 300 ? `${text.slice(0, 299)}…` : text;
}
