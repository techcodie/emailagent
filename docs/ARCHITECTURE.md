# Architecture

One core, three front doors: a **CLI** for the team, a **web server** for approvals, unsubscribes, click links, bounce webhooks and the admin page, and an **MCP server** so an AI client (Claude Desktop, Claude Code) can prepare drafts. Contact data never leaves this server: the AI sees only our public pages, approved images and totals.

Version 2 puts an **app** in front of the same core (served by the same web server at `/`, with a JSON API under `/api`), adds an **Inbox** that reads replies over IMAP, and opens the MCP server to Claude on the web, desktop and phone at `/mcp`, behind OAuth 2.1. See [Version 2](#version-2-the-app-settings-and-accounts) at the end of this page.

```
                 ┌──────────── weekly run (Mon 10:00 IST) ────────────┐
features.yaml ─► pick ─► read page ─► facts + exact quotes ─► write ─► build ─► QA (code + AI)
                                                                              │ pass
                       approver ◄── preview email with a link ◄───────────────┘
                          │ Approve (button on a page; a link alone never approves)
                          ▼
   recipients locked ─► each sending day: wave 1 (10%) at the send slot ─► 2 h check ─► the rest of the day's cap
                          │                                     │
                 bounces/complaints (SES → SNS → webhook)   pause if a limit is crossed (late ones too)
                 unsubscribes (one click) ───────────────► "do not email" list
```

## Module map

| Path | Owner | What it does |
|---|---|---|
| `src/types.ts` | core | Shared data shapes |
| `src/config.ts` | core | Environment → `Config` (`loadConfig` lists every problem in one `ConfigError`); `loadEnvFile`, `describeConfig`, `isEmail`, `addressOf`, `mailFromDomain`, `publicBaseUrlProblem` (with `MAIL_TRANSPORT=smtp`, `PUBLIC_BASE_URL` must be a public https address; `SES_SNS_TOPIC_ARN`, when set, must be an SNS topic ARN) |
| `src/db/schema.ts`, `src/db/store.ts` | core | SQLite store; every read and write goes through `Store` |
| `src/util/crypto.ts` | core | `normalizeEmail`, `emailHash`, `contentHash`, `signToken`, `verifyToken`, `randomSecret` |
| `src/util/time.ts` | core | `nextCronRun`, `localDay`, `formatLocal`, `addMinutes`, `addHours` |
| `src/util/urls.ts` | core | `parseHttpUrl`, `hostAllowed`, `urlAllowed`, `withUtm`, `snsHostOf` |
| `src/util/log.ts` | core | JSON logs to stderr, secrets redacted |
| `src/site/safe-fetch.ts` | reader | Fetch that refuses private addresses and other domains |
| `src/site/extract.ts` | reader | HTML → `PageContent` |
| `src/site/reader.ts` | reader | `readPage`, `checkImage` |
| `src/features.ts` | reader | Load and check `features.yaml`; image rights; next pick; sitemap discovery |
| `src/contacts/import.ts` | reader | CSV import with the consent rules |
| `src/llm/client.ts` | writer | `LlmClient` interface, errors, prices, `RunBudget`, `createLlmClient` |
| `src/llm/anthropic.ts` | writer | Claude through `@anthropic-ai/sdk` |
| `src/llm/prompts.ts` | writer | House rules and the system prompts |
| `src/pipeline/facts.ts` | writer | Facts with quotes; quotes checked word for word |
| `src/pipeline/write.ts` | writer | The email copy (Claude, or the offline template) |
| `src/pipeline/qa.ts` | writer | Code checks, AI review, verdict |
| `src/email/render.ts` | delivery | Letter-style HTML and plain text, headers |
| `src/links.ts` | delivery | Signed unsubscribe and click links and their handlers |
| `src/send/transport.ts` | delivery | SMTP, `.eml` files, in-memory (tests) |
| `src/notify.ts` | delivery | Internal alerts to the team |
| `src/approval.ts` | delivery | Ask for approval, approve, reject, expire |
| `src/send/worker.ts` | delivery | Waves, daily caps, automatic pauses |
| `src/webhooks/ses.ts` | delivery | SNS signature check; SES bounces and complaints |
| `src/report.ts` | delivery | Monday report |
| `src/pipeline/run.ts` | doors | Orchestrates a run; client drafts; edits |
| `src/web/server.ts`, `src/web/pages.ts` | doors | Fastify app and its pages |
| `src/scheduler.ts` | doors | Cron jobs in the configured time zone |
| `src/mcp.ts` | doors | MCP server (stdio) |
| `src/cli.ts` | doors | The `outreach` command |

## Rules every module follows

- **Nothing sends without a person's approval.** Only `send/worker.ts` sends to contacts, and only campaigns in status `approved`/`sending` whose recipients were locked by `approveCampaign`. Test sends go only to `cfg.people.testRecipients`.
- **No contact data reaches the AI.** Prompts contain page text, facts, feature and image records, and segment labels. Never names or addresses. The worker adds the greeting when it sends.
- **Consent first.** Only contacts with consent `granted` and not on the "do not email" list are ever queued; the worker checks the list again right before each send.
- **All text from pages and models is data.** HTML-escape everything that goes into a page or an email. The model never chooses a URL: the link is always the feature page from `features.yaml`.
- **Logs go to stderr** through `log`, never `console.log` (stdout is the MCP channel). Never log secrets, email bodies or contact addresses; log ids and counts.
- **Times** are stored as ISO strings in UTC. Local days and slots use `cfg.schedule.timezone`.
- **Files with personal data are private.** A new data folder is created `0700`, the database file `0600` (an older one, and its `-wal` and `-shm` files, are set to `0600` when opened), and the file transport writes its outbox folder `0700` and each `.eml` file `0600`.
- **Settings** come from `.env`, or the file named by `ENV_FILE`; variables already in the environment win. The CLI and the MCP server change to the folder that holds the file, so relative paths in it (`DATABASE_PATH`, `FEATURES_FILE`, `OUTBOX_DIR`) are read from there.
- **Every state change** of a campaign uses `store.transition(...)` (compare-and-set) and writes `store.audit(...)`.

## Contracts

These signatures are what the other modules call. Implement them exactly; add private helpers freely.

### Reader

```ts
// src/site/safe-fetch.ts
export interface SafeFetchOptions {
  allowedHosts: readonly string[];   // exact or "*.domain"; checked on every redirect hop
  allowPrivate: boolean;             // false: refuse loopback/private/link-local/CGNAT/metadata IPs (v4 and v6, incl. IPv4-mapped)
  requireHttps: boolean;
  method?: 'GET' | 'HEAD';           // default GET
  timeoutMs?: number;                // default 15000, whole request
  maxBytes?: number;                 // default 3_000_000 after decompression
  maxRedirects?: number;             // default 5
  accept?: string;
}
export interface SafeFetchResult { url: string; finalUrl: string; status: number; contentType: string; headers: Record<string, string>; body: Buffer }
export class FetchBlockedError extends Error { readonly reason: string }   // host not allowed, private IP, too big, bad scheme…
export function isPrivateAddress(ip: string): boolean;
export function safeFetch(url: string, opts: SafeFetchOptions): Promise<SafeFetchResult>;
// Resolve DNS yourself and connect to the checked IP (custom `lookup` on http/https.request), so DNS rebinding cannot bypass the check.

// src/site/extract.ts
export function extractPage(html: string, pageUrl: string, opts?: { maxTextChars?: number }): PageContent; // default maxTextChars 60_000

// src/site/reader.ts
export function readPage(url: string, cfg: Config): Promise<PageContent>;          // HTML only; charset-aware; throws FetchBlockedError / Error
export function checkImage(url: string, cfg: Config): Promise<{ ok: boolean; bytes: number | null; contentType: string | null; problem: string | null }>;
// ok only for https (unless allowPrivateFetch) jpeg/png/gif on an allowed host, ≤ cfg.rules.maxImageBytes. WebP/AVIF/SVG → problem (Outlook).

// src/features.ts
export function parseFeatures(yamlText: string, cfg: Config): { features: Feature[]; problems: string[] };
export function loadFeatures(cfg: Config): Feature[];             // reads cfg.site.featuresFile; throws Error listing problems
export function eligibleImages(feature: Feature): FeatureImage[];  // owned|licensed, not AI-made, people only with a release
export function unsendableReason(feature: Feature): string | null; // not live, no page address, or no approved image → why
export function recentSend(history: readonly FeatureHistory[], featureId: string, segmentId: string, now: Date, repeatGapWeeks: number): Date | null; // last send inside the gap
export interface FeaturePick { feature: Feature; segment: string; reason: string }
export function pickNext(
  features: readonly Feature[],
  history: readonly FeatureHistory[],
  segments: readonly SegmentDef[],
  opts: { now: Date; repeatGapWeeks: number; lastSegment: string | null; preferSegment?: string },
): FeaturePick | null;
export function discoverFromSitemap(cfg: Config, known: readonly Feature[]): Promise<Array<{ url: string; title: string | null }>>;

// src/contacts/import.ts
export function parseCsv(text: string): string[][];               // RFC 4180, BOM, CRLF, quoted commas/newlines
export interface ImportReport { rows: number; created: number; updated: number; trackA: number; trackB: number; keptWithdrawn: number; suppressed: number; invalid: Array<{ line: number; problem: string }> }
export function importContacts(store: Store, csvText: string, cfg: Config, opts: { actor: string; defaultSegment?: string; dryRun?: boolean }): ImportReport;
```

**`features.yaml` format** (snake_case in YAML, camelCase in `Feature`):

```yaml
features:
  - id: fabric-library             # [a-z0-9-], unique
    name: Fabric library
    url: https://www.example.com/fabrics   # must be on an allowed host
    status: live                   # live | beta | hidden — only live features are picked
    audience: [fashion, film_ott]  # segment ids from SEGMENTS
    priority: 2                    # 1–3, default 1
    angle_hint: Find a fabric by colour, weave or weight   # optional
    images:                        # optional; only these may appear in emails
      - id: fabric-grid
        url: https://www.example.com/email/fabric-grid.png
        alt: The fabric library showing swatches in a grid
        owner: Our team (screenshot)
        license: owned             # owned | licensed
        shows_people: false
        people_release: false
        ai_made: false
        bytes: 84000               # optional
```

**Pick rule.** Segments alternate: prefer a segment other than `lastSegment` (or `preferSegment` when given). Candidates: live features with a page address and at least one approved image (`eligibleImages`), whose audience has the segment, not sent to that segment within `repeatGapWeeks`. A feature counts as sent to a segment as soon as one email of its campaign went out, even if the campaign was cancelled later. Score = priority × weeks since it last went to that segment (never sent = very large). Highest wins; ties keep file order. If the preferred segment has no candidate, try the others. `reason` explains the choice in one sentence.

**CSV columns** (header row, case-insensitive; `group` is accepted for `segment`): `email` (required), `name`, `company`, `role`, `segment`, `country`, `source`, `last_activity_at`, `consent_method` (form | written_reply | other), `consent_at`, `consent_where`, `consent_proof`, `notice_version`, `consent_wording`, `topics` (separated by `;`), `consent_ip`, `consent_user_agent`.
A row gives consent `granted` only with a valid `consent_at` (not in the future), a valid `consent_method` and a non-empty `consent_proof`; every other valid row gives consent `none`.
- A row whose address is on the "do not email" list is **not imported**: nothing about the person is saved or changed, so a re-import cannot undo an unsubscribe or an erasure. It counts as `suppressed`.
- A re-import re-grants a withdrawn consent only when its `consent_at` is later than the withdrawal (the store enforces it); otherwise the consent stays withdrawn and the row counts as `keptWithdrawn`. A row without consent never downgrades an existing consent to `none`.
- The report counts saved rows by the consent on record afterwards: **Track A** (`granted`, can be emailed) or **Track B** (anything else: kept, never emailed by the agent).

### Writer

```ts
// src/llm/client.ts
export interface LlmUsage { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
export interface LlmJsonRequest<T> { step: 'facts' | 'write' | 'qa'; model: string; system: string; user: string; schema: z.ZodType<T>; effort: Effort; maxTokens?: number }
export interface LlmJsonResponse<T> { data: T; usage: LlmUsage; model: string }
export interface LlmClient { readonly name: string; json<T>(req: LlmJsonRequest<T>): Promise<LlmJsonResponse<T>> }
export type LlmErrorKind = 'auth' | 'refusal' | 'max_tokens' | 'invalid_output' | 'rate_limit' | 'api' | 'network';
export class LlmError extends Error { readonly kind: LlmErrorKind }
export function costUsd(model: string, usage: LlmUsage): number;     // price table; unknown model → Opus 5.5 prices
export class BudgetExceededError extends Error {}
export class RunBudget { constructor(limitInr: number, usdInr: number); add(costUsd: number): void; get spentInr(): number; assertWithin(): void }
export interface StepContext { store: Store; runId: number | null; campaignId: number | null; budget: RunBudget }
export function callJson<T>(llm: LlmClient, req: LlmJsonRequest<T>, ctx: StepContext): Promise<T>;
// callJson: one retry on invalid_output, records every attempt with store.addLlmCall (tokens, cost, ok/error, input/output for the audit), adds cost to the budget, then assertWithin().
export function createLlmClient(cfg: Config): LlmClient | null;      // null when LLM_PROVIDER=offline

// src/pipeline/facts.ts
export function verifyQuotes(facts: readonly Fact[], pageText: string): { verified: Fact[]; rejected: Array<{ fact: Fact; reason: string }> }; // quotes of 4 to 40 words, on the page word for word
export function extractFacts(llm: LlmClient | null, page: PageContent, feature: Feature, cfg: Config, ctx: StepContext): Promise<{ facts: Fact[]; rejected: Array<{ fact: Fact; reason: string }>; notes: string[] }>;

// src/pipeline/write.ts
export interface WriteInput { feature: Feature; segment: SegmentDef; facts: readonly Fact[]; images: readonly FeatureImage[]; recentSubjects: readonly string[]; qaNotes?: readonly string[] }
export interface WriteOutput { content: EmailContent; claimMap: ClaimLink[]; notes: string[]; writer: string }
export function writeEmail(llm: LlmClient | null, input: WriteInput, cfg: Config, ctx: StepContext): Promise<WriteOutput>;
// content.linkUrl is always input.feature.url; the image is one of input.images (by id) or null.

// src/pipeline/qa.ts
export type ClaimRules = 'writer' | 'strict' | 'edited';
export interface CheckInput { content: EmailContent; facts: readonly Fact[]; claimMap: readonly ClaimLink[]; feature: Feature; rendered: RenderedEmail; cfg: Config;
  claimRules?: ClaimRules;                 // default 'writer'
  droppedFactIds?: readonly string[] }     // facts dropped because their quote is not on the page
export const SUBJECT_MAX = 55;
export function bodyWords(content: EmailContent): number;  // the three paragraphs plus the link text
export function codeChecks(input: CheckInput): QaIssue[];
// Subject: over 55 characters, any "!", or a word in capitals only (other than the platform and feature names and acronyms) → fix.
// Words: bodyWords outside MIN_WORDS..MAX_WORDS → fix.
// Claims: an empty claim map → fix; a claim resting on a dropped fact → block; a claim on an unknown fact → fix;
// a claim sentence not in the paragraphs → fix ('warn' under 'edited', where a person answers for the edit).
// 'strict' (a client draft with no AI review) also needs every sentence of the paragraphs in the claim map
// with a verified fact → fix `claim_uncovered`.
export function aiReview(llm: LlmClient, input: { content: EmailContent; facts: readonly Fact[]; checks: readonly QaIssue[]; renderedText: string; segment: SegmentDef }, cfg: Config, ctx: StepContext): Promise<AiReview>;
export function combineQa(checks: readonly QaIssue[], ai: AiReview | null, now: Date): QaResult;
// verdict: any 'block' check or ai 'block' → block; else any 'fix' check or ai 'fix' → fix; else pass.
```

### Delivery

```ts
// src/links.ts
export function unsubscribeUrl(cfg: Config, recipient: { contactId: number; email: string }): string; // `${publicBaseUrl}/u/${token}`; token {c, h: emailHash}
export function clickUrl(cfg: Config, campaignId: number, contactId: number): string;                // `${publicBaseUrl}/c/${token}`; token {m, c}
export function trackedDestination(cfg: Config, campaign: Pick<Campaign, 'id' | 'featureId' | 'segment' | 'linkUrl'>): string; // linkUrl + UTM
export const PREVIEW_UNSUBSCRIBE_PATH = '/u/preview';
export function maskEmail(email: string): string;                                                   // "p****@example.com"
export function handleUnsubscribe(deps: { store: Store; cfg: Config }, token: string, via: 'one_click' | 'page'): { ok: false } | { ok: true; maskedEmail: string; already: boolean };
export function handleClick(deps: { store: Store; cfg: Config }, token: string): { location: string } | null; // records a click event; never redirects off the campaign's own link

// src/email/render.ts
export interface RenderRecipient { contactId: number | null; email: string; firstName: string | null; consentAt: string | null }
export interface RenderLinks { unsubscribeUrl: string; clickUrl: string }
export function firstNameOf(name: string | null): string | null;
export function sampleRecipient(): RenderRecipient;  // for previews: "Priya", no contact id
export function renderEmail(
  campaign: EmailContent & { campaignId: number | null; featureId: string; segment: string },
  cfg: Config, recipient: RenderRecipient, links: RenderLinks,
): RenderedEmail;
export function previewLinks(cfg: Config, campaign: Pick<Campaign, 'id' | 'featureId' | 'segment' | 'linkUrl'> | null, linkUrl: string): RenderLinks;
// Letter style (plan 3.4/6.0): ~600px single column, greeting, paragraph 1, paragraph 2, image, paragraph 3, one plain text link,
// sign-off, then the footer of plan 5.3: why they get it (with the consent date when known), legal name, postal address,
// "This is a promotional email.", a visible one-click unsubscribe link, the privacy email, the right to object.
// Hidden preheader. Plain-text part with the same content. Headers: List-Unsubscribe, List-Unsubscribe-Post: List-Unsubscribe=One-Click,
// Feedback-ID, and X-SES-CONFIGURATION-SET when configured. Everything escaped.

// src/send/transport.ts
export function createTransport(cfg: Config): Transport;          // 'smtp' (nodemailer, pooled) or 'file' (.eml files in cfg.mail.outboxDir)
export class MemoryTransport implements Transport { readonly name: 'memory'; readonly sent: OutgoingMessage[]; failWith(err: TransportError | null): void }
export function toTransportError(err: unknown): TransportError;
// setup (our own mail setup, temporary): sign-in, connection, TLS and DNS codes, and any SMTP command other than RCPT TO or DATA
// (e.g. 535 at AUTH, a refused MAIL FROM). Otherwise: 5xx at RCPT TO or DATA → permanent; 4xx and the rest → temporary.
// TransportError(message, permanent, responseCode = null, setup = false)
// Message ids are stored without angle brackets.

// src/notify.ts
export function notifyTeam(deps: { cfg: Config; transport: Transport }, subject: string, text: string): Promise<void>; // to cfg.people.reportTo; never throws

// src/approval.ts
export class ApprovalError extends Error { readonly code: 'not_found' | 'not_pending' | 'expired' | 'changed' | 'no_recipients' | 'qa_not_passed' }
export function fingerprintOf(campaign: Campaign): string;          // first 16 characters of contentHash
export function draftExpiresAt(cfg: Config, campaign: Campaign): Date; // last QA check (or creation) + APPROVAL_TTL_HOURS
export function approvalSummary(deps: { store: Store; cfg: Config; now?: Date }, campaign: Campaign): string; // what `outreach approve` shows
export function approvalUrl(cfg: Config, campaign: Campaign, approverEmail: string, now?: Date): string; // /approve/<token>; token {m, h: first 16 of contentHash, a: first 16 of emailHash(approver)}; expires with the campaign
export function requestApproval(deps: { store: Store; cfg: Config; transport: Transport; now?: Date }, campaignId: number, actor: string): Promise<{ sentTo: string[]; expiresAt: string; recipients: number }>;
export type VerifiedApproval = { ok: true; campaign: Campaign; approver: string } | { ok: false; reason: 'invalid' | 'not_found' | 'expired' | 'changed' | 'not_pending' };
export function verifyApprovalToken(deps: { store: Store; cfg: Config }, token: string, now?: Date): VerifiedApproval;
export function approveCampaign(deps: { store: Store; cfg: Config; now?: Date }, campaignId: number, by: string, opts?: { expectedHash?: string; note?: string }): { sendAt: string; recipients: number; wave1: number };
export function rejectCampaign(deps: { store: Store; cfg: Config; now?: Date }, campaignId: number, by: string, note: string): void;
export function expireStaleApprovals(deps: { store: Store; cfg: Config; now?: Date }): number; // pending requests past expiresAt, and drafts past draftExpiresAt
// approveCampaign and requestApproval expire (status `expired`) a draft past draftExpiresAt instead of going on.

// src/send/worker.ts
export interface WorkerDeps { store: Store; cfg: Config; transport: Transport; now?: () => Date; sleep?: (ms: number) => Promise<void>; batchSize?: number }
export interface TickReport { stopped: boolean; campaigns: Array<{ id: number; sent: number; failed: number; skipped: number; status: CampaignStatus; note: string | null }> }
export function runSendTick(deps: WorkerDeps): Promise<TickReport>;
export function pauseCampaign(deps: { store: Store; cfg: Config; transport: Transport }, campaignId: number, reason: string, actor: string): Promise<boolean>;
export function resumeCampaign(deps: { store: Store; cfg: Config }, campaignId: number, note: string, actor: string): boolean;
export function dailyCapFor(store: Store, cfg: Config, at: Date): { cap: number; sentThatDay: number; dayNumber: number };
export function firstWaveSize(total: number, percent: number): number;                        // ceil(total × percent%), at least 1
export function firstDayWave(store: Store, cfg: Config, recipients: number, slot: Date | null): number; // wave 1 of the first sending day

// src/webhooks/ses.ts
export function isValidSnsCertUrl(url: string, host?: string): boolean; // https .pem on `host`, or on sns.<region>.amazonaws.com(.cn) without one
export function verifySnsSignature(msg: Record<string, unknown>, fetchCert: (url: string) => Promise<string>, host?: string): Promise<boolean>;
export function checkSnsCertificate(pem: string, now?: Date): void;   // throws unless an X.509 certificate valid at `now`
export function handleSnsMessage(deps: { store: Store; cfg: Config; fetchCert?: (url: string) => Promise<string>; confirm?: (subscribeUrl: string) => Promise<void>; now?: Date }, body: unknown): Promise<{ status: number; message: string }>;
// The certificate and the SubscribeURL must be on snsHostOf(SES_SNS_TOPIC_ARN): SNS in the topic's own region.
// A notification is recorded once: its MessageId is kept for 30 days (a repeat answers 200 "duplicate"), and one
// published more than 30 days ago is ignored. Remembering the id and recording the events share one transaction.

// src/report.ts
export interface WeeklyReport { subject: string; text: string; html: string }
export function buildWeeklyReport(store: Store, cfg: Config, now: Date): WeeklyReport;
export function sendWeeklyReport(deps: { store: Store; cfg: Config; transport: Transport; now?: Date }): Promise<WeeklyReport>;
// Covers every campaign that sent email in the week, whatever its status now (a campaign cancelled after it sent
// shows "CANCELLED: <note>" and how many were never sent), plus those still sending or paused.
```

**Sending rules (plan sections 2, 4.7 and 8).**
- `approveCampaign` locks recipients with `store.eligibleRecipients(segment, { minDaysBetweenEmails })`, most recently active first. `sendAt` = next `SEND_SLOTS_CRON` time. The first `firstDayWave` of them (`ceil(WAVE_FIRST_PERCENT%)` of what the first sending day's cap allows, at least 1) are marked wave 1.
- **Every sending day** (a local day in `TIMEZONE`) starts with its own first wave: `ceil(WAVE_FIRST_PERCENT%)` of that day's room, then a wait of `WAVE_GAP_MINUTES` and a check of the limits, then the rest of the day's cap (audit `campaign.day_start`).
- **Daily cap:** the n-th sending day may send `WARMUP_DAILY_CAPS[n-1]`, then `DAILY_SEND_CAP`. When the cap is reached, the campaign continues at the first send slot of a later local day.
- **Send slots:** a campaign starts or goes on only on the day of its slot. If that day has passed (an old approval, or a resume days later), it moves to the next send slot instead of sending at once (audit `campaign.slot_missed`).
- **Pause** (campaign → `paused`, team alerted) when hard bounces ≥ `HARD_BOUNCE_PAUSE_RATE` or complaints ≥ `COMPLAINT_PAUSE_RATE` of emails sent. Complaints over the limit, for the campaign or over 30 days (distinct people), also stop all sending. Only a person restarts, with a note. After a restart, only a complaint from a person whose first complaint came after the stop stops sending again.
- **Late events:** bounces and complaints keep arriving after the last batch. For 30 days after its last email, a finished campaign (`sent` or `cancelled`) is checked again each tick; crossing a limit stops all sending (audit `campaign.late_limit`), and after a restart only new events stop it again.
- Right before each send, skip anyone now on the "do not email" list or whose consent is no longer `granted` (an erased person has neither).
- **Claims:** each recipient is claimed (`claimed_at`) in a committed write before the mail server is called. If the result is never recorded (the process died), the next tick marks the person sent ("Possibly sent") and alerts the team, so nobody is emailed twice. If the database fails after the mail server accepted an email, the campaign pauses at once.
- **Failures:** a setup error (sign-in refused, connection, TLS, sender refused) pauses the campaign at once; the person stays queued and no attempt is counted. Temporary failures retry up to 3 attempts. Permanent ones (5xx at `RCPT TO` or `DATA`) fail at once, and a permanent "no such user" also goes on the list as `hard_bounce`. If more than 20% of at least 20 attempts in a tick fail, pause.

### Doors

```ts
// src/pipeline/run.ts
export interface RunDeps { store: Store; cfg: Config; llm: LlmClient | null; transport: Transport; now?: () => Date;
  readPage?: (url: string, cfg: Config) => Promise<PageContent>;                                 // default: the reader's readPage
  features?: Feature[];                                                                          // default: loadFeatures(cfg)
  checkImage?: (url: string, cfg: Config) => Promise<{ ok: boolean; problem: string | null }> }  // images without `bytes`; default: the reader's checkImage
export type DraftOutcome = 'pending_approval' | 'draft' | 'blocked' | 'skipped' | 'failed';
export interface DraftOptions { kind: RunKind; actor: string; featureId?: string; segment?: string; requestApproval: boolean }
export interface DraftResult { runId: number; campaign: Campaign | null; outcome: DraftOutcome; message: string }
export const MAX_REWRITES = 2;
export function draftCampaign(deps: RunDeps, opts: DraftOptions): Promise<DraftResult>;    // never throws: errors become outcome 'failed'
export interface FeatureBrief { feature: Feature; page: { title: string; description: string; headings: string[]; excerpt: string }; facts: Fact[]; images: FeatureImage[] }
export function getFeatureBrief(deps: RunDeps, featureId: string): Promise<FeatureBrief>; // facts taken without AI
export interface ClientDraftInput { featureId: string; segment: string; subject: string; preheader: string; paragraphs: string[]; linkText: string;
  imageId: string | null; imageAlt?: string; claimMap: ClaimLink[]; facts: Fact[]; actor: string }
export function saveClientDraft(deps: RunDeps, input: ClientDraftInput): Promise<Campaign>;
export type DraftEdits = Partial<{ subject: string; preheader: string; paragraphs: string[]; linkText: string; imageId: string | null; imageAlt: string }>;
export function reviseDraft(deps: RunDeps, campaignId: number, edits: DraftEdits, actor: string): Promise<Campaign>;
export function cancelCampaign(deps: { store: Store }, campaignId: number, by: string, note: string): void;
export function describeFailure(err: unknown): string;    // plain English; missing Anthropic credentials → AUTH_HELP
```

- **Weekly runs skip** (`kind: 'weekly'`) when an open campaign exists (`store.openCampaigns()`), so they make at most one email a week. Manual and MCP drafts do not skip; the per-person `MIN_DAYS_BETWEEN_EMAILS` rule still holds.
- **Early stops:**
  - A page that cannot be read ends the run `failed`.
  - Fewer than 2 verified facts end it `blocked`.
  - A weekly run that ends `blocked` or `failed` alerts the team.
- **Rewrites.** QA `fix` sends the draft back to the writer with the notes, at most `MAX_REWRITES` times (only with an AI writer). If it still does not `pass`, it is saved as `blocked`.
- **Notes.** Notes from the steps are added to the QA result as `warn` checks: `facts_note` (facts step), `image_note` (an image left out), `writer_note` (writer) and `repeat_note` (a person chose a feature inside the repeat gap). They never block.
- **Chosen features.** A feature named by `featureId` must be live, with a page and an approved image (`unsendableReason`). For an MCP client (`kind: 'mcp'`) the repeat gap still holds: a feature that went to the group within `REPEAT_GAP_WEEKS` is `blocked`. A person at the CLI (`kind: 'manual'`) may repeat it; the draft then carries a `repeat_note` for the approver.
- **Images.** Only `eligibleImages` are used. With `bytes` in `features.yaml`, the size is checked against `MAX_IMAGE_BYTES`. Without it, `checkImage` fetches the file.
- **Offline facts** are whole sentences of `page.text`. Because the page text collapses whitespace, a heading can be glued to the front of a sentence; such headings are dropped first.
- **`saveClientDraft`** refuses a feature that cannot be emailed or that went to the group within `REPEAT_GAP_WEEKS`. It reads the page again and re-verifies every quote the client sent; facts that cannot be verified are dropped before QA, and a claim resting on one blocks the draft. Without an AI model the claim rules are `strict`. A `pass` saves the campaign as `draft`, anything else as `blocked`.
- **`reviseDraft`** edits draft, blocked or pending campaigns, and the link stays the feature page. A pending campaign goes back to `draft`, so its old approval links stop working. `writer` becomes `mcp-client` for MCP actors, and `person` for everyone else. The claim rules are `strict` for an MCP client without an AI model, else `edited`. `facts_note` and `repeat_note` checks carry over.
- **`cancelCampaign`** cancels anything not finished (draft, blocked, pending, approved, sending or paused). It needs a note.

```ts
// src/web/server.ts
export interface ServerDeps { store: Store; cfg: Config; transport: Transport; llm?: LlmClient | null; now?: () => Date;
  sns?: { fetchCert?: (url: string) => Promise<string>; confirm?: (subscribeUrl: string) => Promise<void> }; // tests
  rateLimitPerMinute?: number }                                                                             // default 60
export function buildServer(deps: ServerDeps): FastifyInstance;           // tests use app.inject(...)
export function startServer(deps: ServerDeps): Promise<FastifyInstance>;  // listens on HOST:PORT
```

| Route | What it does |
|---|---|
| `GET /health` | `{"ok":true}` |
| `GET /approve/:token` | The approval page shows the email at 600 and 375 px (sandboxed `srcdoc` iframes), the QA result (and who wrote the draft when no AI review ran), the facts with quotes, the claim map, the recipients and the wave plan of the first sending day. Viewing it changes nothing |
| `POST /approve/:token` | `action=approve` (note optional) or `action=reject` (note required). Approve passes the token's content-hash prefix as `expectedHash`, so only the content the approver saw can be approved. Answers: 409 if the email changed or nothing is pending; 410 if the request expired; 404 if the link is invalid |
| `GET /u/:token` | A confirm page with the masked address, or "already unsubscribed" |
| `POST /u/:token` | Unsubscribes, whatever the body (RFC 8058). It counts as `one_click` when the body contains `List-Unsubscribe=One-Click`, and as `page` otherwise |
| `GET` or `POST /u/preview` | A preview page; it removes nobody |
| `GET /c/:token` | Counts the click, then a 302 to the campaign's tagged link. A bad token gets a 404 page |
| `POST /webhooks/ses` | The raw SNS body (any content type, up to 512 KB) goes to `handleSnsMessage`, with the server's clock |
| `GET /admin`, `GET /admin/campaigns/:id` | The admin pages: sending switch, campaigns, audience, the "do not email" list |
| `POST /admin/stop`, `/admin/resume`, `/admin/campaigns/:id/pause\|resume\|cancel` | Form fields `name` plus `reason` or `note`. Answers 303 back to the page, or 409 when the campaign's status does not allow the action |

- **Headers on every response:**
  - `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src https: data:` (plus `http:` with `ALLOW_PRIVATE_FETCH`) `; form-action 'self'; base-uri 'none'; frame-ancestors 'none'`;
  - `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Cache-Control: no-store`;
  - `Referrer-Policy: no-referrer`, because tokens live in URLs. The exception is `same-origin` on the admin routes: they have no tokens, and their form posts need their own origin.
- **Rate limit:** per client address and by the route Fastify matched (so `/%61pprove/...` spends the same budget as `/approve/...`): `/approve/:token`, the unsubscribe page `GET /u/:token`, `/c/:token` and the admin routes, 60 a minute by default, then 429 with `Retry-After`. The one-click `POST /u/:token` is never limited: mailbox providers send RFC 8058 posts from shared addresses. The count is kept in memory, per process. `trustProxy: 'loopback'` takes the client address from nginx on the same machine.
- **Bodies:** every content type is read as raw bytes, up to 64 KB (512 KB for the webhook). Token parameters may be up to 2048 characters.
- **Admin:**
  - Its routes are not registered while `ADMIN_PASSWORD` is empty, so every spelling of `/admin` answers 404.
  - The checks run as a hook of the admin routes themselves (an encapsulated plugin), so they hold for any path that reaches an admin route, percent-encoded or not.
  - It uses Basic auth with the user `admin`, compared in constant time.
  - A POST needs an `Origin` on the `PUBLIC_BASE_URL` host, or a `Referer` on it when `Origin` is missing or `null`.
  - The audit actor is `admin page (<name>)`.

```ts
// src/scheduler.ts
export interface SchedulerDeps { store: Store; cfg: Config; transport: Transport; llm: LlmClient | null; now?: () => Date }
export interface ScheduledJob { name: 'draft' | 'report' | 'send' | 'expiry'; pattern: string; nextRun: Date | null; stopped: boolean }
export interface Scheduler { jobs(): ScheduledJob[]; stop(): void }
export const SEND_TICK_CRON = '* * * * *';
export const EXPIRY_CRON = '*/15 * * * *';
export function startScheduler(deps: SchedulerDeps): Scheduler;
export function runSafely(job: string, run: () => Promise<void>): Promise<void>; // logs a failure, never throws
```

Four croner jobs run in `TIMEZONE`. None overlaps itself, and an error is logged (`runSafely`) and never stops the process or the other jobs.

| Job | Schedule | What it runs |
|---|---|---|
| draft | `DRAFT_CRON` | `draftCampaign` (weekly, asks for approval) |
| report | `REPORT_CRON` | `sendWeeklyReport` |
| send | every minute | `runSendTick` |
| expiry | every 15 minutes | `expireStaleApprovals` (pending requests and drafts); alerts the team when any expired |

```ts
// src/mcp.ts
export const MCP_TOOLS = ['list_features', 'get_feature', 'list_images', 'draft_email', 'save_draft', 'revise_draft',
  'get_draft', 'request_approval', 'get_last_results', 'audience_summary'] as const;
export function createMcpServer(deps: RunDeps): McpServer;
```

- **Start-up:** `node dist/mcp.js` loads `ENV_FILE` (or `./.env`), changes to that file's folder, opens the store and connects over stdio.
- **Boundary:** the process holds the whole config (`TOKEN_SECRET`, `SMTP_URL`) and the whole database, because `request_approval` signs and emails approval links. The tools are the boundary only while the client cannot read those files itself; [MCP.md](MCP.md) says how to run it as another OS user.
- **Results:** each tool returns one JSON text block, or `isError` with `describeFailure`'s message.
- **Audit:** the actor is `mcp-client (<client name>)`.
- **What the tools do not do:**
  - `draft_email` uses kind `mcp` and never asks for approval. Neither it nor `save_draft` can repeat a feature to a group within `REPEAT_GAP_WEEKS`.
  - `request_approval` returns a count of approvers, not their addresses.
  - No tool reads contacts, approves, sends or edits the "do not email" list.

```ts
// src/cli.ts
export function runCli(argv: readonly string[]): Promise<number>;   // 0 done, 1 failed, 2 wrong usage
export function tickLines(report: TickReport, stamp: string): string[]; // what `worker` prints: each campaign, then a stop
```

- **Parsing:** each command parses strictly with `node:util` `parseArgs`, and every command takes `--help`.
- **Settings:** `loadEnvFile`, then a change to the env file's folder.
- **Logs:** one-shot commands set `OUTREACH_SILENT=1`, so only errors are logged and the command prints its own results. `serve` and the looping `worker` keep JSON logs.
- **Actor:** a person at the CLI is `cli (<OS user name>)`.
- **`approve --by`** must be one of `APPROVER_EMAILS`. Without `--hash` the command prints `approvalSummary` (who gets it and when, the QA result, the whole email as a reader sees it, and the fingerprint) and approves nothing (exit 1). With `--hash <fingerprint>` it passes that as `expectedHash`, so only the text the approver read is approved.
- **`init`** creates `.env` from the packaged `.env.example` (with a new `TOKEN_SECRET`) and the database, and copies the packaged `config/features.example.yaml` to `FEATURES_FILE` when that file does not exist.
- **`worker --once`** prints `tickLines`: what each campaign sent and its new status, then a line saying that all sending is stopped when it is (after the campaign lines, so a tick that sent and then stopped shows both), or "Nothing to send now."

## Version 2: the app, settings and accounts

Version 2 adds an app in the browser on top of everything above. The pipeline, the waves, the approval rules and the token pages are unchanged.

### One server, one runtime

`outreach serve` (or `npm start`) runs one process: the JSON API under `/api`, the app at `/` (built into `dist/ui`), the version 1 token pages (`/approve`, `/u`, `/c`, `/webhooks/ses`, `/admin`), and the scheduler.

`src/runtime.ts` holds the store and the **effective config**. Everything reads `rt.cfg`, `rt.transport` and `rt.llm` through getters. When a setting is saved in the app, `rt.reload()` rebuilds them and tells the listeners (the scheduler restarts its jobs, so a new schedule applies at once). The version 1 pages get the same getters through `serverDepsFromRuntime`, so they follow saved settings too.

### Settings

- `src/settings/keys.ts` lists every setting. The keys are the version 1 environment variable names, each with a zod check and a `secret` flag.
- The effective config is built in this order: first-run defaults, then settings saved in the app, then the server's environment. A non-empty environment variable always wins; the app shows those fields as "Set on the server". `loadConfig` itself is unchanged.
- `SMTP_URL` is put together from the `SMTP_*` settings (user and password URL-encoded) unless the environment sets it.
- Secrets (the Claude key, mail passwords, the push key) are saved encrypted with AES-256-GCM. The key comes from `TOKEN_SECRET` through HKDF, and the setting's name is bound in, so a value cannot be moved to another key. The browser only ever sees "Saved" (and, for the Claude key, the owner sees "ends in 4f2a"); no character of a mail password is ever sent back.
- `TOKEN_SECRET` comes from the environment, or is made once and kept in `<data folder>/token-secret` (readable by the owner only). So a fresh folder needs no `.env`.
- While nobody owns the install, the server keeps a one-time setup code in `<data folder>/setup-code.txt` and prints it. Creating the owner account needs it, unless the request comes from the same computer.

### Accounts

- People sign in with email and password. Passwords are scrypt hashes. Roles: viewer (reads), approver (approves, replies, contacts, features, pause), owner (everything).
- A session is 32 random bytes in an HttpOnly cookie (`ea_session`, SameSite=Lax, Secure on https). The database keeps only its SHA-256. Sessions last 30 days after last use.
- Every state-changing `/api` request must be JSON and carry `X-CSRF-Token`. The token is an HMAC of the session (or, before sign-in, of a pre-session cookie), so there is no token table.
- Failed sign-ins are limited: 5 per 15 minutes for one address from one IP, 30 per IP.
- `outreach reset-password --email <email>` sets a new password on the server itself, for when nobody can receive email yet.

### Updates

`Store.audit()` returns the entry's id and maps it to an update (`src/updates/from-audit.ts`), so the command line, the scheduler, Claude and the app all appear in one timeline. Events with no person behind them (a reply arrived, the inbox is failing) call `publishUpdate()` directly. Titles are built from current rows and never hold an email address. The bell, Home, push and the daily summary all read the `updates` table; each person has their own "read up to" marker.

### Registries

- `src/web/api/index.ts` lists the API plugins, one file per area. Each registers routes with `ctx.route(key, access, handler)`: the access level is required, so no route is public by accident. Keys and types come from `src/api/contract.ts`.
- `src/jobs/index.ts` lists extra scheduled jobs (inbox fetch, daily summary, push). They skip while setup is unfinished, and in demo mode unless they say otherwise.
- Features live in the `features` table (`src/db/features-repo.ts`). `config/features.yaml` is imported once if it exists. Only images whose rights a person confirmed reach the writer.
- Every email we send carries a Message-ID we chose and stored, so replies can be matched to it.

### The app

- `ui/` holds the app: Preact with TSX, bundled by esbuild (`ui/build.mjs`) into `dist/ui` with hashed file names. `src/web/spa.ts` serves it at `/` for every app route, with the service worker (`ui/sw.ts`), the icons, and a web manifest that carries the company's name and brand colour, so it can be installed to a phone's home screen.
- `scripts/start.mjs` (`npm start`) builds the server and the app when `dist` is missing or older than the code, then runs `serve`.
- Every response carries a strict Content-Security-Policy (`default-src 'self'`, no inline scripts, nothing from other sites). Endpoints that show an incoming email's HTML set their own, stricter policy for a sandboxed frame.
- The app talks only to `/api`, with types shared through `src/api/contract.ts`. Pages live in `ui/pages/`, shared parts in `ui/components/`, and the router, session, theme and push helpers in `ui/lib/`. The brand colour is darkened only where text on it could not reach WCAG AA contrast, in light and dark (`ui/lib/colour.ts`).

### The setup wizard and demo data

- `src/setup/` decides which setup step comes next from what is already saved (`state.ts`, `steps.ts`), and holds the mail presets (`mail-presets.ts`). The test buttons send a real test email and open a real IMAP connection, then report in plain words.
- `src/demo/` seeds an invented costume platform and records every row it made in `demo_rows`. While `demo_mode` is set in `meta`, the effective config forces `MAIL_TRANSPORT=file`, and jobs that would reach the outside skip. "Remove demo data" deletes exactly the recorded rows, children before parents. Seeding refuses to run over real contacts.

### The inbox

```
IMAP mailbox ──(every 2 min, "Check now")──► fetch.ts: new UIDs since the last run, in batches of 25
   │                                             │
   │                              parse.ts (mailparser) ─► bounces.ts ─► hard bounce: "do not email" + pause check
   │                                             │
   │                              match.ts: In-Reply-To / References ─► a Message-ID we sent? a known contact?
   │                                             │ neither: dropped, never stored
   │                              clean.ts: strip names, addresses, phone numbers, quotes, signatures
   │                                             │
   │                              triage.ts (Claude) or rules.ts (offline): label, summary, suggested answer
   │                                             │ stop request ─► "do not email" at once
   ▼                              threads.ts: our email first, then every reply in order
 send.ts ◄── Send (a person, or Claude with confirm: true): threaded reply, Sent copy over IMAP when possible
```

- `src/inbox/mailbox.ts` is the small `Mailbox` interface. `imap-mailbox.ts` implements it with imapflow; `memory-mailbox.ts` is the in-memory fake the tests use through `setMailboxFactory()`.
- The mailbox is opened read-only. The position is kept in `meta` (`imap_uid_validity`, `imap_last_uid`); a changed UIDVALIDITY starts again from the last 14 days. One run reads at most 200 messages and skips very large ones before downloading them, so a full mailbox never fills a small server's memory.
- Suggested answers may use only facts already stored for the company's pages. After Claude answers, code checks that links point to the company's own site and that every number, price or date appears in a fact; otherwise a safe template answer is used, with a note.
- Every email we send gets a Message-ID we chose, stored on the send row, so `match.ts` can find the email and the person a reply belongs to.
- Incoming HTML is cleaned with sanitize-html and served only to a sandboxed frame without scripts; remote images stay blocked until the person asks for them.
- More in [INBOX.md](INBOX.md).

### Claude: OAuth 2.1 and MCP over HTTP

- `src/web/api/oauth.ts` serves the metadata documents (RFC 9728 and RFC 8414), registration (RFC 7591), `/oauth/authorize`, `/oauth/token` and `/oauth/revoke`. The logic is in `src/oauth/`: `register.ts`, `authorize.ts` (checks the request and parks it until the person presses Allow on `/connect/allow` in the app), `token.ts` (codes with PKCE S256, rotating refresh tokens with reuse detection), `bearer.ts` (checks the access token on `/mcp`) and `repo.ts` (clients, requests, grants, codes and tokens, stored as SHA-256 hashes).
- `src/mcp/http.ts` serves `/mcp` with the SDK's `StreamableHTTPServerTransport`, stateless, with JSON answers. Each call builds a fresh MCP server bound to the person behind the token, so the tools act with that person's role. Without a valid token it answers 401 with `WWW-Authenticate` pointing at the protected resource metadata.
- `src/mcp/tools-v2.ts` holds the tools. Inputs are checked with zod. Text from incoming emails comes back wrapped as `{"untrusted": {...}}`. Calls and sent replies are rate-limited per connection, and every action is audited as `claude (<app name>) for <person>`.
- `src/mcp.ts` is the stdio server for local use. It serves the same tools as the owner.
- A test runs the whole flow with the SDK's own client and OAuth client provider: discovery, registration, sign-in, Allow, token, tool calls, refresh, and the end of access once the app is removed in Connected apps (`test/mcp-oauth-flow.test.ts`).

### Notifications

- `src/push/vapid.ts` makes the VAPID key pair on first use (the private key is an encrypted secret) and signs the ES256 JWT with `node:crypto`. Pushes carry no payload.
- `src/jobs/push-dispatch.ts` reads new rows in `updates` after the last one it handled, maps them to the five push kinds (approval needed, interested reply, sending paused, weekly report ready, inbox failing), and pushes to the subscriptions of the people each kind is for. The service worker then fetches the newest updates and shows them.
- `src/summary/daily.ts` and `src/jobs/daily-summary.ts` send the optional daily summary email (off by default).

### On a server

`Dockerfile` builds in stages and runs as the `node` user with one volume, `/data`, and a health check on `/health`. `docker-compose.yml` puts Caddy (`deploy/Caddyfile`) in front for automatic https on `DOMAIN`; the app's port is not published. See [SETUP.md](SETUP.md).
