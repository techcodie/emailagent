# Architecture

One core, three front doors: a **CLI** for the team, a **web server** for approvals, unsubscribes, click links, bounce webhooks and the admin page, and an **MCP server** so an AI client (Claude Desktop, Claude Code) can prepare drafts. Contact data never leaves this server: the AI sees only our public pages, approved images and totals.

```
                 ┌──────────── weekly run (Mon 10:00 IST) ────────────┐
features.yaml ─► pick ─► read page ─► facts + exact quotes ─► write ─► build ─► QA (code + AI)
                                                                              │ pass
                       approver ◄── preview email with a link ◄───────────────┘
                          │ Approve (button on a page; a link alone never approves)
                          ▼
   recipients locked ─► wave 1 (10%) at the next send slot ─► 2 h check ─► wave 2
                          │                                     │
                 bounces/complaints (SES → SNS → webhook)   pause if a limit is crossed
                 unsubscribes (one click) ───────────────► "do not email" list
```

## Module map

| Path | Owner | What it does |
|---|---|---|
| `src/types.ts` | core | Shared data shapes |
| `src/config.ts` | core | Environment → `Config`; `loadEnvFile`, `describeConfig`, `isEmail`, `addressOf`, `mailFromDomain` |
| `src/db/schema.ts`, `src/db/store.ts` | core | SQLite store; every read and write goes through `Store` |
| `src/util/crypto.ts` | core | `normalizeEmail`, `emailHash`, `contentHash`, `signToken`, `verifyToken`, `randomSecret` |
| `src/util/time.ts` | core | `nextCronRun`, `localDay`, `formatLocal`, `addMinutes`, `addHours` |
| `src/util/urls.ts` | core | `parseHttpUrl`, `hostAllowed`, `urlAllowed`, `withUtm` |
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

**Pick rule.** Segments alternate: prefer a segment other than `lastSegment` (or `preferSegment` when given). Candidates: live features whose audience has the segment and whose URL host is allowed, not sent to that segment within `repeatGapWeeks`. Score = priority × weeks since it last went to that segment (never sent = very large). Highest wins; ties keep file order. If the preferred segment has no candidate, try the others. `reason` explains the choice in one sentence.

**CSV columns** (header row, case-insensitive; `group` is accepted for `segment`): `email` (required), `name`, `company`, `role`, `segment`, `country`, `source`, `last_activity_at`, `consent_method` (form | written_reply | other), `consent_at`, `consent_where`, `consent_proof`, `notice_version`, `consent_wording`, `topics` (separated by `;`), `consent_ip`, `consent_user_agent`.
A row is **Track A** (consent `granted`) only with a valid `consent_at`, a valid `consent_method` and a non-empty `consent_proof`. Every other valid row is stored as **Track B** (consent `none`): kept, never emailed by the agent. Re-imports never re-grant a withdrawn consent (the store enforces it) and never downgrade an existing consent to `none`.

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
export function verifyQuotes(facts: readonly Fact[], pageText: string): { verified: Fact[]; rejected: Array<{ fact: Fact; reason: string }> };
export function extractFacts(llm: LlmClient | null, page: PageContent, feature: Feature, cfg: Config, ctx: StepContext): Promise<{ facts: Fact[]; rejected: Array<{ fact: Fact; reason: string }>; notes: string[] }>;

// src/pipeline/write.ts
export interface WriteInput { feature: Feature; segment: SegmentDef; facts: readonly Fact[]; images: readonly FeatureImage[]; recentSubjects: readonly string[]; qaNotes?: readonly string[] }
export interface WriteOutput { content: EmailContent; claimMap: ClaimLink[]; notes: string[]; writer: string }
export function writeEmail(llm: LlmClient | null, input: WriteInput, cfg: Config, ctx: StepContext): Promise<WriteOutput>;
// content.linkUrl is always input.feature.url; the image is one of input.images (by id) or null.

// src/pipeline/qa.ts
export interface CheckInput { content: EmailContent; facts: readonly Fact[]; claimMap: readonly ClaimLink[]; feature: Feature; rendered: RenderedEmail; cfg: Config }
export function codeChecks(input: CheckInput): QaIssue[];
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
export function toTransportError(err: unknown): TransportError;   // 5xx → permanent; 4xx, timeouts, connection errors → temporary
// Message ids are stored without angle brackets.

// src/notify.ts
export function notifyTeam(deps: { cfg: Config; transport: Transport }, subject: string, text: string): Promise<void>; // to cfg.people.reportTo; never throws

// src/approval.ts
export class ApprovalError extends Error { readonly code: 'not_found' | 'not_pending' | 'expired' | 'changed' | 'no_recipients' | 'qa_not_passed' }
export function approvalUrl(cfg: Config, campaign: Campaign, approverEmail: string, now?: Date): string; // /approve/<token>; token {m, h: first 16 of contentHash, a: first 16 of emailHash(approver)}; expires with the campaign
export function requestApproval(deps: { store: Store; cfg: Config; transport: Transport; now?: Date }, campaignId: number, actor: string): Promise<{ sentTo: string[]; expiresAt: string; recipients: number }>;
export type VerifiedApproval = { ok: true; campaign: Campaign; approver: string } | { ok: false; reason: 'invalid' | 'not_found' | 'expired' | 'changed' | 'not_pending' };
export function verifyApprovalToken(deps: { store: Store; cfg: Config }, token: string, now?: Date): VerifiedApproval;
export function approveCampaign(deps: { store: Store; cfg: Config; now?: Date }, campaignId: number, by: string, opts?: { expectedHash?: string; note?: string }): { sendAt: string; recipients: number; wave1: number };
export function rejectCampaign(deps: { store: Store; cfg: Config; now?: Date }, campaignId: number, by: string, note: string): void;
export function expireStaleApprovals(deps: { store: Store; cfg: Config; now?: Date }): number;

// src/send/worker.ts
export interface WorkerDeps { store: Store; cfg: Config; transport: Transport; now?: () => Date; sleep?: (ms: number) => Promise<void>; batchSize?: number }
export interface TickReport { stopped: boolean; campaigns: Array<{ id: number; sent: number; failed: number; skipped: number; status: CampaignStatus; note: string | null }> }
export function runSendTick(deps: WorkerDeps): Promise<TickReport>;
export function pauseCampaign(deps: { store: Store; cfg: Config; transport: Transport }, campaignId: number, reason: string, actor: string): Promise<boolean>;
export function resumeCampaign(deps: { store: Store; cfg: Config }, campaignId: number, note: string, actor: string): boolean;

// src/webhooks/ses.ts
export function isValidSnsCertUrl(url: string): boolean;
export function verifySnsSignature(msg: Record<string, unknown>, fetchCert: (url: string) => Promise<string>): Promise<boolean>;
export function handleSnsMessage(deps: { store: Store; cfg: Config; fetchCert?: (url: string) => Promise<string>; confirm?: (subscribeUrl: string) => Promise<void> }, body: unknown): Promise<{ status: number; message: string }>;

// src/report.ts
export interface WeeklyReport { subject: string; text: string; html: string }
export function buildWeeklyReport(store: Store, cfg: Config, now: Date): WeeklyReport;
export function sendWeeklyReport(deps: { store: Store; cfg: Config; transport: Transport; now?: Date }): Promise<WeeklyReport>;
```

**Sending rules (plan sections 2, 4.7 and 8).**
- `approveCampaign` locks recipients with `store.eligibleRecipients(segment, { minDaysBetweenEmails })`: wave 1 is the first `ceil(n × WAVE_FIRST_PERCENT%)` (at least 1), wave 2 the rest. `sendAt` = next `SEND_SLOTS_CRON` time.
- The worker sends wave 1 at `sendAt`, waits `WAVE_GAP_MINUTES`, checks the limits, then sends wave 2.
- Daily cap: the n-th sending day may send `WARMUP_DAILY_CAPS[n-1]`, then `DAILY_SEND_CAP`. If the cap is reached, the campaign continues at the next send slot.
- Pause (campaign → `paused`, team alerted) when hard bounces ≥ `HARD_BOUNCE_PAUSE_RATE` or complaints ≥ `COMPLAINT_PAUSE_RATE` of emails sent. Complaints over the limit, for the campaign or over 30 days, also stop all sending. Only a person restarts, with a note.
- Right before each send, skip anyone now on the "do not email" list or whose consent is no longer `granted`.
- Temporary failures retry up to 3 attempts; permanent ones fail at once, and a permanent "no such user" also goes on the list as `hard_bounce`. If more than 20% of at least 20 attempts in a tick fail, pause (likely a setup problem).

### Doors

```ts
// src/pipeline/run.ts
export interface RunDeps { store: Store; cfg: Config; llm: LlmClient | null; transport: Transport; now?: () => Date;
  readPage?: (url: string, cfg: Config) => Promise<PageContent>; features?: Feature[] }
export type DraftOutcome = 'pending_approval' | 'draft' | 'blocked' | 'skipped' | 'failed';
export function draftCampaign(deps: RunDeps, opts: { kind: RunKind; actor: string; featureId?: string; segment?: string; requestApproval: boolean }):
  Promise<{ runId: number; campaign: Campaign | null; outcome: DraftOutcome; message: string }>;
export function getFeatureBrief(deps: RunDeps, featureId: string): Promise<{ feature: Feature; page: { title: string; description: string; headings: string[]; excerpt: string }; facts: Fact[]; images: FeatureImage[] }>;
export function saveClientDraft(deps: RunDeps, input: { featureId: string; segment: string; subject: string; preheader: string; paragraphs: string[]; linkText: string; imageId: string | null; imageAlt?: string; claimMap: ClaimLink[]; facts: Fact[]; actor: string }): Promise<Campaign>;
export function reviseDraft(deps: RunDeps, campaignId: number, edits: Partial<{ subject: string; preheader: string; paragraphs: string[]; linkText: string; imageId: string | null; imageAlt: string }>, actor: string): Promise<Campaign>;
```

- Weekly runs skip when an open campaign exists (`store.openCampaigns()`), so one email per week at most.
- Fewer than 2 verified facts → the run ends `blocked` and the team is told why.
- QA `fix` → rewrite with the notes, at most twice; still not `pass` → saved as `blocked`.
- `saveClientDraft` re-reads the page and re-verifies every quote the client sent; unverifiable facts are dropped before QA.

Web routes: `GET /health`; `GET|POST /approve/:token`; `GET|POST /u/:token` (POST is RFC 8058 one-click and accepts any body); `GET /u/preview`; `GET /c/:token`; `POST /webhooks/ses`; `GET /admin`, `GET /admin/campaigns/:id`, `POST /admin/stop`, `POST /admin/resume`, `POST /admin/campaigns/:id/pause|resume|cancel` (Basic auth with `ADMIN_PASSWORD`, plus an Origin check on POST).

MCP tools: `list_features`, `get_feature`, `list_images`, `draft_email`, `save_draft`, `revise_draft`, `get_draft`, `request_approval`, `get_last_results`, `audience_summary`. No tool reads contacts, approves, sends or edits the "do not email" list.
