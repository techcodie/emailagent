/**
 * The contract between the server and the app (version 2).
 *
 * Types only, with no runtime code, so the server (src/) and the app (ui/) can both
 * `import type` from here and never drift apart. Every JSON endpoint is listed in
 * `ApiEndpoints` with its minimum role, query, body and response.
 *
 * Conventions:
 * - Times are ISO 8601 strings in UTC (`IsoDate`). The app shows them in the company's time zone.
 * - Money is in Indian rupees unless the name says otherwise.
 * - Ids of campaigns, contacts, threads, messages, users and updates are numbers; feature and
 *   segment ids are strings.
 * - Every state-changing request sends `Content-Type: application/json` and the
 *   `X-CSRF-Token` header (the token comes from `GET /api/session`).
 * - Errors answer with an HTTP status and `ApiErrorBody`.
 * - Text that came from outside the company (incoming email) is plain text and is always
 *   shown escaped. Fields that hold it say so in their comment.
 */

// ---------------------------------------------------------------------------
// Basics
// ---------------------------------------------------------------------------

export type IsoDate = string;

/** owner: everything. approver: approve, reply, contacts, features, pause. viewer: read only. */
export type Role = 'owner' | 'approver' | 'viewer';

/** Who may call an endpoint: `public` needs no session; a role means a session with at least that role. */
export type Access = 'public' | Role;

export interface OkResponse {
  ok: true;
}

export type ApiErrorCode =
  | 'bad_request'
  | 'not_signed_in'
  | 'forbidden'
  | 'not_found'
  | 'conflict'
  | 'gone'
  | 'too_large'
  | 'rate_limited'
  | 'csrf_failed'
  | 'setup_required'
  | 'setup_done'
  | 'mail_failed'
  | 'inbox_failed'
  | 'ai_failed'
  | 'server_error';

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    /** One or two plain sentences a business owner understands. Never a stack trace or a secret. */
    message: string;
    /** Field name → what is wrong with it, for forms. */
    fields?: Record<string, string>;
  };
}

/** A page of a long list. Pass `nextCursor` back as `cursor` for the next page. */
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

/** "HH:MM", 24-hour, in the company's time zone. */
export type ClockTime = string;

/** Result of a "test" button: plain words, safe to show as they are. */
export interface TestResult {
  ok: boolean;
  message: string;
  /** A hint on what to try next when it failed. */
  hint: string | null;
}

/** A saved secret is never sent back. The app shows "Saved, ends in 4f2a". */
export interface SecretStatus {
  saved: boolean;
  /** Last 4 characters, or null when nothing is saved. */
  endsWith: string | null;
  /** True when the server's environment sets it; the app shows it read-only. */
  fromServer: boolean;
}

// ---------------------------------------------------------------------------
// Session, sign-in, users
// ---------------------------------------------------------------------------

export interface UserView {
  id: number;
  name: string;
  email: string;
  role: Role;
  /** Gets the "waiting for your OK" emails and pushes. */
  receivesApprovals: boolean;
  active: boolean;
  /** Invited but has not set a password yet. */
  invitePending: boolean;
  lastLoginAt: IsoDate | null;
  createdAt: IsoDate;
}

export interface BrandView {
  companyName: string;
  /** "#RRGGBB". */
  brandColour: string;
  /** `/brand/logo?v=<n>` or null. */
  logoUrl: string | null;
}

export interface SetupSummary {
  /** No owner account yet: the app opens the welcome screen. */
  needsOwner: boolean;
  /** The owner finished (or skipped) every step, or chose demo data. */
  complete: boolean;
  nextStep: SetupStepId | null;
  /** The owner step needs the one-time setup code (the request did not come from this computer). */
  needsSetupCode: boolean;
}

export interface SessionInfo {
  user: UserView | null;
  /** Send as `X-CSRF-Token` on every state-changing request. Changes at sign-in and sign-out. */
  csrfToken: string;
  setup: SetupSummary;
  brand: BrandView;
  /** Demo data is loaded: show the banner and the "Remove demo data" button. */
  demo: boolean;
  /** What runs without the real thing: AI off (offline writer) or mail written to files only. */
  offline: { ai: boolean; mail: boolean };
  sendingStopped: boolean;
  unreadUpdates: number;
  /** Package version, e.g. "2.0.0". */
  version: string;
}

export interface LoginRequest {
  email: string;
  password: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  /** At least 10 characters. */
  newPassword: string;
}

/** What the welcome page shows for an invite link. */
export interface InviteInfo {
  email: string;
  name: string;
  role: Role;
  companyName: string;
  expiresAt: IsoDate;
  /** True for a password reset link: the person already has an account and chooses a new password. */
  reset: boolean;
}

/** "Email me a reset link" on the sign-in page. */
export interface ResetRequest {
  email: string;
}

export interface AcceptInviteRequest {
  token: string;
  password: string;
}

export interface TeamView {
  users: UserView[];
}

export interface InviteRequest {
  name: string;
  email: string;
  role: Role;
  receivesApprovals: boolean;
}

export interface InviteResult {
  user: UserView;
  /** Shown once with a Copy button. Valid 7 days. */
  inviteUrl: string;
  /** True when the invite was also emailed. */
  emailed: boolean;
}

export interface UserPatch {
  name?: string;
  role?: Role;
  receivesApprovals?: boolean;
  active?: boolean;
}

// ---------------------------------------------------------------------------
// Setup wizard
// ---------------------------------------------------------------------------

export type SetupStepId =
  | 'owner'
  | 'company'
  | 'email'
  | 'claude'
  | 'approvers'
  | 'schedule'
  | 'contacts'
  | 'features'
  | 'done';

/** `from_server`: the server's environment already sets everything this step asks for. */
export type SetupStepStatus = 'todo' | 'done' | 'skipped' | 'from_server';

export interface SetupStep {
  id: SetupStepId;
  status: SetupStepStatus;
}

export interface SetupState {
  summary: SetupSummary;
  steps: SetupStep[];
  company: CompanySettings;
  email: EmailAccountSettings;
  claude: ClaudeSettings;
  approvers: UserView[];
  schedule: ScheduleSettings;
  contactsCount: number;
  featuresCount: number;
}

export interface SetupOwnerRequest {
  name: string;
  email: string;
  password: string;
  /** Needed only when `SetupSummary.needsSetupCode` is true. */
  setupCode?: string;
}

export interface SetupApproversRequest {
  /** The owner approves too (ticked by default). */
  includeMe: boolean;
  /** Each becomes an approver with an invite link. */
  others: Array<{ name: string; email: string }>;
}

export interface SetupSkipRequest {
  step: SetupStepId;
}

/** Answer to `POST /api/setup/approvers`: the invite links to copy, shown once. */
export interface SetupApproversResult {
  state: SetupState;
  invites: InviteResult[];
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface SegmentView {
  /** [a-z0-9_], at most 32 characters; made from the label for a new group. */
  id: string;
  label: string;
  contacts: number;
  canEmail: number;
}

export interface SegmentInput {
  /** Leave out for a new group. A group with contacts or emails cannot be removed. */
  id?: string;
  label: string;
}

export interface CompanySettings {
  companyName: string;
  /** One line about the company, used in Claude's house rules. */
  description: string;
  /** The company website, e.g. "https://www.example.com". Facts come only from this site. */
  website: string;
  legalName: string;
  postalAddress: string;
  privacyEmail: string;
  brandColour: string;
  logoUrl: string | null;
  segments: SegmentView[];
  /** Field names set by the server's environment (shown read-only). */
  lockedFields: string[];
}

export interface CompanySettingsInput {
  companyName: string;
  description: string;
  website: string;
  legalName: string;
  postalAddress: string;
  privacyEmail: string;
  brandColour: string;
  segments: SegmentInput[];
}

/** PNG or JPEG as a data: URL, at most 512 KB. SVG is refused (it can carry scripts). */
export interface LogoUploadRequest {
  dataUrl: string;
}

export type MailPresetId = 'gmail' | 'zoho' | 'microsoft365' | 'ses' | 'hostinger' | 'godaddy' | 'other';

export type MailSecurity = 'tls' | 'starttls';

export interface MailPreset {
  id: MailPresetId;
  label: string;
  smtp: { host: string; port: number; security: MailSecurity } | null;
  imap: { host: string; port: number; security: MailSecurity } | null;
  /** Gmail and Google Workspace: an app password, which needs 2-Step Verification. */
  needsAppPassword: boolean;
  /** Short "where do I find this" steps, plain words. */
  help: string[];
  /** e.g. Microsoft 365 often blocks password sign-in. */
  warning: string | null;
  /** Where the user goes to make an app password or find the settings. */
  helpUrl: string | null;
}

export interface MailServerSettings {
  host: string;
  port: number;
  security: MailSecurity;
  username: string;
  password: SecretStatus;
}

export interface EmailAccountSettings {
  /** `file`: emails become files on the server and nothing is really sent (trial and demo). */
  mode: 'file' | 'smtp';
  preset: MailPresetId | null;
  fromName: string;
  fromEmail: string;
  replyTo: string | null;
  smtp: MailServerSettings | null;
  imap: (MailServerSettings & { folder: string }) | null;
  ses: { configurationSet: string | null; snsTopicArn: string | null };
  /** True when SMTP_URL comes from the server's environment. */
  smtpFromServer: boolean;
  lockedFields: string[];
}

export interface MailServerInput {
  host: string;
  port: number;
  security: MailSecurity;
  username: string;
  /** Leave out to keep the saved password. */
  password?: string;
}

export interface EmailAccountInput {
  mode: 'file' | 'smtp';
  preset: MailPresetId | null;
  fromName: string;
  fromEmail: string;
  replyTo: string | null;
  smtp?: MailServerInput;
  /** null turns the inbox off. `sameAsSmtp` reuses the SMTP user name and password. */
  imap?: (MailServerInput & { folder?: string; sameAsSmtp: boolean }) | null;
  ses?: { configurationSet: string | null; snsTopicArn: string | null };
}

export interface TestSendRequest {
  /** Defaults to the signed-in user's own address. Must be a team member's address. */
  to?: string;
}

/** Test an inbox connection, with the form's unsaved values when given. */
export interface TestInboxRequest {
  imap?: MailServerInput & { folder?: string; sameAsSmtp: boolean };
}

export type ClaudeStatus = 'ok' | 'not_checked' | 'failing' | 'off';

export interface ClaudeSettings {
  mode: 'claude' | 'offline';
  key: SecretStatus;
  model: string;
  status: ClaudeStatus;
  lastError: string | null;
  costThisMonthInr: number;
  budgetPerRunInr: number;
  lockedFields: string[];
}

export type ClaudeSettingsInput = { mode: 'claude'; apiKey?: string } | { mode: 'offline' };

export interface ScheduleSettings {
  timezone: string;
  draftDay: Weekday;
  draftTime: ClockTime;
  sendDays: Weekday[];
  sendTime: ClockTime;
  reportDay: Weekday;
  reportTime: ClockTime;
  /** Hours an approval request stays open. */
  approvalHours: number;
  /** The cron lines behind the friendly fields. `custom` when a cron cannot be shown as day and time. */
  advanced: { draftCron: string; sendSlotsCron: string; reportCron: string; custom: boolean };
  lockedFields: string[];
}

export interface ScheduleInput {
  timezone: string;
  draftDay: Weekday;
  draftTime: ClockTime;
  sendDays: Weekday[];
  sendTime: ClockTime;
  reportDay: Weekday;
  reportTime: ClockTime;
  approvalHours: number;
}

export interface LimitsSettings {
  warmupDailyCaps: number[];
  dailySendCap: number;
  minDaysBetweenEmails: number;
  repeatGapWeeks: number;
  /** Percent, e.g. 2 for 2%. */
  hardBouncePausePercent: number;
  /** Percent, e.g. 0.1 for 0.1%. */
  complaintPausePercent: number;
  waveFirstPercent: number;
  waveGapMinutes: number;
  runBudgetInr: number;
  lockedFields: string[];
}

export type LimitsInput = Omit<LimitsSettings, 'lockedFields'>;

export type PushKind = 'approval_needed' | 'interested_reply' | 'sending_paused' | 'weekly_report' | 'inbox_failing';

export interface NotificationSettings {
  /** Off by default. */
  dailySummaryEmail: boolean;
  dailySummaryTime: ClockTime;
  /** Who gets the weekly report and the daily summary. */
  reportEmails: string[];
  /** Which updates make a push on installed apps. All on by default. */
  pushKinds: PushKind[];
}

export type NotificationInput = NotificationSettings;

export interface SendingState {
  stopped: boolean;
  reason: string | null;
  at: IsoDate | null;
  by: string | null;
}

export interface StopAllRequest {
  reason: string;
}

export interface ResumeAllRequest {
  note: string;
}

export interface SettingsView {
  company: CompanySettings;
  email: EmailAccountSettings;
  claude: ClaudeSettings;
  schedule: ScheduleSettings;
  limits: LimitsSettings;
  notifications: NotificationSettings;
  team: UserView[];
  sending: SendingState;
  demo: boolean;
  publicBaseUrl: string;
}

export interface DemoRemoveResult {
  removed: number;
  setup: SetupSummary;
}

// ---------------------------------------------------------------------------
// Updates (the timeline, the bell and push)
// ---------------------------------------------------------------------------

export type UpdateKind =
  | 'email.drafted'
  | 'email.checks_passed'
  | 'email.blocked'
  | 'email.draft_failed'
  | 'email.edited'
  | 'email.approval_requested'
  | 'email.approved'
  | 'email.rejected'
  | 'email.expired'
  | 'email.test_sent'
  | 'email.sending_started'
  | 'email.wave_sent'
  | 'email.daily_cap'
  | 'email.paused'
  | 'email.resumed'
  | 'email.cancelled'
  | 'email.finished'
  | 'email.late_limit'
  | 'sending.stopped'
  | 'sending.resumed'
  | 'reply.received'
  | 'reply.sent'
  | 'contact.unsubscribed'
  | 'contact.do_not_email'
  | 'contact.bounced'
  | 'contact.complained'
  | 'contact.erased'
  | 'contacts.imported'
  | 'feature.added'
  | 'feature.changed'
  | 'report.ready'
  | 'summary.sent'
  | 'inbox.failing'
  | 'inbox.recovered'
  | 'claude.connected'
  | 'claude.disconnected'
  | 'claude.failing'
  | 'settings.changed'
  | 'team.changed'
  | 'demo.loaded';

export type UpdateTone = 'neutral' | 'good' | 'attention' | 'problem';

export interface UpdateItem {
  id: number;
  kind: UpdateKind;
  /** One plain line, e.g. "Wave 1 sent to 42 people". */
  title: string;
  /** An optional second line. May quote a contact's words (escaped, never HTML). */
  body: string | null;
  /** An app path, e.g. "/emails/12" or "/inbox/5". */
  href: string | null;
  tone: UpdateTone;
  /** Who did it, e.g. "Anil", "Claude (connected app)", "Automatic". */
  actor: string | null;
  emailId: number | null;
  threadId: number | null;
  contactId: number | null;
  /** Inbox label for `reply.received`. */
  label: InboxLabel | null;
  at: IsoDate;
  unread: boolean;
}

export interface UpdatesQuery {
  /** Updates with an id below this one (for "Show older"). */
  before?: number;
  /** 1 to 100, default 30. */
  limit?: number;
  /** "1": unread only. */
  unread?: '1';
  emailId?: number;
  threadId?: number;
  contactId?: number;
}

export interface UpdatesPage {
  items: UpdateItem[];
  nextBefore: number | null;
  unread: number;
}

export interface MarkReadRequest {
  /** Marks this update and every older one as read for the signed-in user. */
  upToId: number;
}

export interface UnreadCount {
  unread: number;
}

// ---------------------------------------------------------------------------
// Web Push
// ---------------------------------------------------------------------------

export interface PushKey {
  /** VAPID public key, base64url; null when push cannot work here (no https). */
  publicKey: string | null;
  supported: boolean;
}

export interface PushSubscribeRequest {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushUnsubscribeRequest {
  endpoint: string;
}

// ---------------------------------------------------------------------------
// Home
// ---------------------------------------------------------------------------

export interface EmailNumbers {
  recipients: number;
  sent: number;
  delivered: number;
  /** People who clicked (each person once). */
  clicks: number;
  replies: number;
  interested: number;
  unsubscribes: number;
  bounces: number;
  complaints: number;
}

export type ThisWeekStepId = 'feature_picked' | 'draft_written' | 'waiting_for_ok' | 'scheduled' | 'sending' | 'done';

export interface ThisWeekStep {
  id: ThisWeekStepId;
  /** "Feature picked", "Draft written", "Waiting for your OK", "Scheduled", "Sending", "Done". */
  label: string;
  state: 'done' | 'current' | 'upcoming' | 'problem';
  at: IsoDate | null;
  /** e.g. "Fabric library, for fashion designers" or "Paused: bounces reached 2%". */
  detail: string | null;
}

export type NextActionKind =
  | 'finish_setup'
  | 'approve'
  | 'fix_draft'
  | 'draft_now'
  | 'resume'
  | 'reply_inbox'
  | 'connect_mail'
  | 'add_contacts'
  | 'add_features'
  | 'none';

export interface NextAction {
  kind: NextActionKind;
  /** The big button's words, e.g. "Review and approve". */
  label: string;
  /** App path the button opens. */
  href: string;
}

export interface ThisWeek {
  emailId: number | null;
  /** e.g. "Waiting for your OK on “Find the right fabric faster”". */
  headline: string;
  steps: ThisWeekStep[];
  nextAction: NextAction;
  /** When the next weekly draft runs. */
  nextDraftAt: IsoDate | null;
}

export interface RateView {
  /** Fraction, e.g. 0.004 for 0.4%. */
  value: number;
  limit: number;
  state: 'ok' | 'near' | 'over';
}

export interface MailboxStatus {
  mode: 'imap' | 'off' | 'demo';
  connected: boolean;
  failing: boolean;
  lastCheckAt: IsoDate | null;
  lastOkAt: IsoDate | null;
  nextCheckAt: IsoDate | null;
  /** Plain words when failing or off, e.g. "The mail password was refused." */
  message: string | null;
}

export interface HealthView {
  dailyCap: number;
  sentToday: number;
  /** Warm-up of a new sending account: day n of m, with that day's cap. Null after warm-up. */
  warmup: { day: number; of: number; cap: number } | null;
  bounceRate: RateView;
  complaintRate: RateView;
  sending: SendingState;
  inbox: MailboxStatus;
  claude: ClaudeStatus;
}

export interface Overview {
  thisWeek: ThisWeek;
  numbers: { thisEmail: EmailNumbers | null; last30Days: EmailNumbers };
  health: HealthView;
  /** Newest 8 updates. */
  updates: UpdateItem[];
  inboxNeedsReply: number;
  demo: boolean;
}

// ---------------------------------------------------------------------------
// Emails (campaigns)
// ---------------------------------------------------------------------------

/**
 * Plain-language stage of a weekly email. From the campaign status:
 * draft → draft, blocked → blocked, pending_approval → waiting_for_ok, approved → scheduled,
 * sending → sending, paused → paused, sent → sent, and rejected, expired, cancelled, failed as they are.
 */
export type EmailStage =
  | 'draft'
  | 'blocked'
  | 'waiting_for_ok'
  | 'scheduled'
  | 'sending'
  | 'paused'
  | 'sent'
  | 'rejected'
  | 'expired'
  | 'cancelled'
  | 'failed';

export interface EmailListItem {
  id: number;
  subject: string;
  featureId: string;
  featureName: string;
  segment: string;
  segmentLabel: string;
  stage: EmailStage;
  createdAt: IsoDate;
  sendAt: IsoDate | null;
  sentAt: IsoDate | null;
  numbers: EmailNumbers;
}

export interface EmailsQuery {
  stage?: EmailStage;
  cursor?: string;
  limit?: number;
}

export type EmailsPage = Page<EmailListItem>;

export type QaLevelView = 'block' | 'fix' | 'warn' | 'info';

export interface EmailCheckView {
  verdict: 'pass' | 'fix' | 'block';
  items: Array<{ level: QaLevelView; code: string; message: string }>;
  /** Claude's review in one or two sentences, or null when no AI review ran. */
  aiSummary: string | null;
  checkedAt: IsoDate;
}

export interface WaveView {
  /** Local day "YYYY-MM-DD" in the company's time zone. */
  day: string;
  wave: 1 | 2;
  planned: number;
  sent: number;
  state: 'waiting' | 'sending' | 'done' | 'paused';
  at: IsoDate | null;
}

export type RecipientState =
  | 'queued'
  | 'sent'
  | 'delivered'
  | 'clicked'
  | 'replied'
  | 'bounced'
  | 'unsubscribed'
  | 'complained'
  | 'failed'
  | 'skipped';

export interface EmailContentView {
  subject: string;
  preheader: string;
  paragraphs: string[];
  linkText: string;
  linkUrl: string;
  image: { id: string; url: string; alt: string } | null;
  /** "claude", "offline", "person", "mcp-client". */
  writer: string;
}

export interface EmailDetail {
  email: EmailListItem;
  content: EmailContentView;
  /** First 16 characters of the content hash. Approving sends it back; a changed email is refused. */
  fingerprint: string;
  /** Rendered for "Priya", a sample reader. Loaded in sandboxed iframes. */
  previewUrls: { desktop: string; phone: string };
  /** The plain-text version as a reader sees it. */
  previewText: string;
  facts: Array<{ id: string; fact: string; quote: string }>;
  claims: Array<{ sentence: string; factIds: string[] }>;
  checks: EmailCheckView;
  approval: {
    requestedAt: IsoDate | null;
    expiresAt: IsoDate | null;
    approvedAt: IsoDate | null;
    approvedBy: string | null;
    decisionNote: string | null;
  };
  pausedReason: string | null;
  waves: WaveView[];
  recipientCounts: Record<RecipientState, number>;
  /** What the signed-in user may do now. */
  can: { approve: boolean; reject: boolean; edit: boolean; testSend: boolean; pause: boolean; resume: boolean; cancel: boolean; requestApproval: boolean };
  timeline: UpdateItem[];
}

export interface RecipientRow {
  contactId: number;
  name: string | null;
  email: string;
  state: RecipientState;
  wave: 1 | 2;
  sentAt: IsoDate | null;
  /** Set when the person replied: the thread to open. */
  threadId: number | null;
}

export interface RecipientsQuery {
  state?: RecipientState;
  cursor?: string;
  limit?: number;
}

export type RecipientsPage = Page<RecipientRow>;

export interface ApproveRequest {
  /** The fingerprint shown with the content the approver read. */
  fingerprint: string;
  note?: string;
}

export interface RejectRequest {
  note: string;
}

export interface PauseRequest {
  reason: string;
}

export interface ResumeRequest {
  /** Required: why it is safe to go on. */
  note: string;
}

export interface CancelRequest {
  note: string;
}

export interface DraftNowRequest {
  featureId?: string;
  segment?: string;
}

export interface DraftNowResult {
  outcome: 'pending_approval' | 'draft' | 'blocked' | 'skipped' | 'failed';
  message: string;
  emailId: number | null;
}

export interface DraftEditsRequest {
  subject?: string;
  preheader?: string;
  paragraphs?: string[];
  linkText?: string;
  imageId?: string | null;
  imageAlt?: string;
}

export interface ApprovalRequestResult {
  sentTo: number;
  expiresAt: IsoDate;
}

// ---------------------------------------------------------------------------
// Inbox
// ---------------------------------------------------------------------------

/** What Claude (or the offline rules) decided an incoming email is. */
export type InboxLabel =
  | 'interested'
  | 'question'
  | 'wants_call'
  | 'not_interested'
  | 'unsubscribe_request'
  | 'out_of_office'
  | 'auto_reply_or_bounce'
  | 'other';

export type InboxFilter = 'needs_reply' | 'interested' | 'all' | 'done';

export interface ThreadListItem {
  id: number;
  contactId: number | null;
  contactName: string | null;
  contactEmail: string;
  /** Untrusted text (from the email). */
  subject: string;
  /** First ~140 characters of the newest message, plain text. Untrusted. */
  snippet: string;
  label: InboxLabel | null;
  /** One line by Claude or the rules, e.g. "Asks whether the fabric library has silk." */
  summary: string | null;
  unread: boolean;
  needsReply: boolean;
  done: boolean;
  doNotEmail: boolean;
  messageCount: number;
  lastMessageAt: IsoDate;
  /** The weekly email this thread answers, if any. */
  emailId: number | null;
}

export interface InboxQuery {
  filter?: InboxFilter;
  q?: string;
  cursor?: string;
  limit?: number;
}

export interface InboxPage extends Page<ThreadListItem> {
  counts: Record<InboxFilter, number>;
  mailbox: MailboxStatus;
}

export interface ThreadMessage {
  id: number;
  direction: 'in' | 'out';
  /** `campaign`: our weekly email; `reply`: a person's message; `bounce`, `auto`: machine messages. */
  kind: 'campaign' | 'reply' | 'bounce' | 'auto';
  fromName: string | null;
  fromEmail: string;
  to: string[];
  at: IsoDate;
  /** Untrusted for incoming messages. */
  subject: string;
  /** Plain text. Untrusted for incoming messages; always shown escaped. */
  text: string;
  /** Sanitised HTML for a sandboxed iframe, or null when the message had none. */
  htmlUrl: string | null;
  /** The HTML asks for remote images; they load only after "Show images". */
  hasRemoteImages: boolean;
  label: InboxLabel | null;
  summary: string | null;
  /** For outgoing replies: who pressed Send. */
  sentBy: string | null;
}

export interface ReplySuggestion {
  /** The answer without greeting and sign-off; the server adds both when sending. */
  text: string;
  by: 'claude' | 'template' | 'person';
  /** The website facts the answer rests on. */
  usedFacts: Array<{ fact: string; quote: string; url: string }>;
  /** e.g. "Claude was not sure about delivery dates, so the answer says you will check." */
  note: string | null;
  updatedAt: IsoDate;
}

export interface ThreadDetail {
  thread: ThreadListItem;
  messages: ThreadMessage[];
  suggestion: ReplySuggestion | null;
  /** How the reply will start and end, for the editor's preview. */
  greeting: string;
  signOff: string;
  canSend: boolean;
  /** Why Send is off, e.g. "This person asked not to be emailed." */
  cannotSendReason: string | null;
  contact: ContactListItem | null;
}

export interface SaveReplyDraftRequest {
  text: string;
}

export interface SendReplyRequest {
  /** The answer as edited by the person (greeting and sign-off are added). */
  text: string;
}

export interface MarkDoneRequest {
  done: boolean;
}

export interface InboxCheckResult {
  newMessages: number;
  newThreads: number;
  mailbox: MailboxStatus;
}

// ---------------------------------------------------------------------------
// Contacts
// ---------------------------------------------------------------------------

/** can_email: consent on record and not on the "do not email" list. kept_only: no consent; never emailed. */
export type ContactStanding = 'can_email' | 'kept_only' | 'do_not_email';

export type ContactFilter = 'all' | ContactStanding;

export interface ContactListItem {
  id: number;
  name: string | null;
  email: string;
  company: string | null;
  segment: string;
  segmentLabel: string;
  standing: ContactStanding;
  consentAt: IsoDate | null;
  lastEmailedAt: IsoDate | null;
  lastReplyLabel: InboxLabel | null;
}

export interface ContactsQuery {
  q?: string;
  filter?: ContactFilter;
  segment?: string;
  cursor?: string;
  limit?: number;
}

export interface ContactsPage extends Page<ContactListItem> {
  counts: Record<ContactFilter, number>;
}

export type ConsentMethodView = 'form' | 'written_reply' | 'other';

export interface ConsentView {
  status: 'granted' | 'withdrawn' | 'none';
  method: ConsentMethodView | null;
  at: IsoDate | null;
  where: string | null;
  proof: string | null;
  noticeVersion: string | null;
  wording: string | null;
  withdrawnAt: IsoDate | null;
  withdrawalMethod: string | null;
}

export interface ConsentInputBody {
  method: ConsentMethodView;
  /** When they agreed; not in the future. */
  at: IsoDate;
  /** Where the proof is kept, e.g. "Signup form export, 1 Dec 2026". */
  proof: string;
  where?: string;
  wording?: string;
  noticeVersion?: string;
}

export type ContactHistoryKind =
  | 'added'
  | 'imported'
  | 'consent_given'
  | 'consent_withdrawn'
  | 'emailed'
  | 'delivered'
  | 'clicked'
  | 'replied'
  | 'reply_sent'
  | 'bounced'
  | 'complained'
  | 'unsubscribed'
  | 'do_not_email'
  | 'edited';

export interface ContactHistoryItem {
  kind: ContactHistoryKind;
  title: string;
  at: IsoDate;
  href: string | null;
}

export interface ContactDetail {
  contact: ContactListItem & {
    role: string | null;
    country: string | null;
    source: string | null;
    lastActivityAt: IsoDate | null;
    createdAt: IsoDate;
  };
  consent: ConsentView;
  doNotEmail: { reason: string; at: IsoDate } | null;
  history: ContactHistoryItem[];
  threads: ThreadListItem[];
}

export interface ContactInput {
  email: string;
  name?: string;
  company?: string;
  role?: string;
  segment: string;
  country?: string;
  source?: string;
  /** null: kept only, never emailed. */
  consent: ConsentInputBody | null;
}

export interface ContactPatch {
  name?: string | null;
  company?: string | null;
  role?: string | null;
  segment?: string;
  country?: string | null;
  /** Records consent given later. Withdrawn consent is only re-granted with a later date. */
  consent?: ConsentInputBody;
}

export interface DoNotEmailRequest {
  note?: string;
}

/** Our column names, as in the v1 CSV format. */
export type ContactField =
  | 'email'
  | 'name'
  | 'company'
  | 'role'
  | 'segment'
  | 'country'
  | 'source'
  | 'last_activity_at'
  | 'consent_method'
  | 'consent_at'
  | 'consent_where'
  | 'consent_proof'
  | 'notice_version'
  | 'consent_wording'
  | 'topics'
  | 'consent_ip'
  | 'consent_user_agent';

export interface ImportPreviewRequest {
  /** The file's text (CSV, UTF-8), at most 5 MB. */
  csv: string;
}

export interface ImportPreview {
  columns: string[];
  /** The first 5 rows. */
  sampleRows: string[][];
  rowCount: number;
  /** Column name → our field, guessed from the header (null: not used). */
  suggestedMapping: Record<string, ContactField | null>;
}

export interface ImportRequest {
  csv: string;
  mapping: Record<string, ContactField | null>;
  /** Used when a row has no segment. */
  defaultSegment: string;
  /**
   * Fills consent_method and consent_proof for rows that have a consent date but no method or proof
   * column. Rows without a consent date stay "kept only".
   */
  consentDefaults: { method: ConsentMethodView; proof: string; where?: string } | null;
  dryRun: boolean;
}

export interface ImportResult {
  dryRun: boolean;
  rows: number;
  created: number;
  updated: number;
  canEmail: number;
  keptOnly: number;
  keptWithdrawn: number;
  /** Rows not imported because the address is on the "do not email" list. */
  doNotEmail: number;
  invalid: Array<{ line: number; problem: string }>;
}

export interface ContactsExportQuery {
  filter?: ContactFilter;
  segment?: string;
}

// ---------------------------------------------------------------------------
// Features
// ---------------------------------------------------------------------------

export type ImageRights = 'owned' | 'licensed' | 'unconfirmed';

export interface FeatureImageView {
  id: string;
  /** The website's own address, as saved and as emails use it. */
  url: string;
  /** Where the app shows it: a signed same-origin address (the app loads pictures from itself only). */
  preview: string;
  alt: string;
  owner: string;
  rights: ImageRights;
  showsPeople: boolean;
  peopleRelease: boolean;
  aiMade: boolean;
  /** May appear in an email (rights confirmed, not AI-made, releases for people). */
  usable: boolean;
  problem: string | null;
}

export interface FeatureView {
  id: string;
  name: string;
  url: string;
  /** One line, used as the writer's angle hint. */
  description: string | null;
  live: boolean;
  audience: string[];
  priority: 1 | 2 | 3;
  images: FeatureImageView[];
  lastSentAt: IsoDate | null;
  lastSentSegment: string | null;
  /** Can be the weekly pick: live, a page, and a usable image. */
  ready: boolean;
  /** Why not ready, in plain words. */
  notReadyReason: string | null;
  source: 'yaml' | 'app' | 'discovered' | 'demo';
}

export interface FeatureImageInput {
  id?: string;
  url: string;
  alt: string;
  owner: string;
  rights: ImageRights;
  showsPeople: boolean;
  peopleRelease: boolean;
  aiMade: boolean;
}

export interface FeatureInput {
  name: string;
  url: string;
  description?: string | null;
  audience: string[];
  priority?: 1 | 2 | 3;
  live: boolean;
  images: FeatureImageInput[];
}

export type FeaturePatch = Partial<FeatureInput>;

export interface SetLiveRequest {
  live: boolean;
}

export interface FeatureProposal {
  /** Stable key for this proposal (the page URL's hash). */
  key: string;
  name: string;
  url: string;
  description: string;
  /**
   * Candidate images found on the page (same site only). `url` is what is saved when ticked;
   * `preview` is the same picture through the app (GET /api/features/picture, signed), which is
   * what the page shows, since the app's pages load pictures from the app only.
   */
  images: Array<{ url: string; alt: string; preview: string }>;
  alreadyAdded: boolean;
}

export interface DiscoverResult {
  proposals: FeatureProposal[];
  pagesRead: number;
  usedClaude: boolean;
  notes: string[];
}

export interface AcceptProposalsRequest {
  items: Array<{
    key: string;
    name: string;
    url: string;
    description: string;
    audience: string[];
    live: boolean;
    /** Only images the person confirmed the rights to. */
    images: Array<{ url: string; alt: string; owner: string; rights: 'owned' | 'licensed'; showsPeople: boolean; peopleRelease: boolean }>;
  }>;
}

// ---------------------------------------------------------------------------
// Connect to Claude (remote MCP with OAuth)
// ---------------------------------------------------------------------------

export type McpToolName =
  | 'get_overview'
  | 'list_updates'
  | 'list_inbox'
  | 'read_thread'
  | 'draft_reply'
  | 'send_reply'
  | 'list_emails'
  | 'get_email'
  | 'start_weekly_draft'
  | 'search_contacts'
  | 'add_contact'
  | 'mark_do_not_email'
  | 'list_features'
  | 'set_feature_live'
  | 'pause_sending'
  | 'stop_all_sending'
  | 'get_settings_summary'
  // Version 1 tools, kept for drafting with Claude:
  | 'get_feature'
  | 'list_images'
  | 'draft_email'
  | 'save_draft'
  | 'revise_draft'
  | 'get_draft'
  | 'request_approval'
  | 'get_last_results'
  | 'audience_summary';

/** The one OAuth scope. */
export type OAuthScope = 'outreach';

export interface ConnectedApp {
  /** The grant id. */
  id: number;
  clientName: string;
  clientUri: string | null;
  /** The team member who allowed it. */
  userName: string;
  createdAt: IsoDate;
  lastUsedAt: IsoDate | null;
}

export interface ConnectView {
  /** `${PUBLIC_BASE_URL}/mcp`. */
  mcpUrl: string;
  /** Claude on the web and phone needs a public https address; `local_only` explains that. */
  reachable: 'public_https' | 'local_only';
  /** e.g. `claude mcp add --transport http outreach https://outreach.example.com/mcp`. */
  claudeCodeCommand: string;
  lastConnectedAt: IsoDate | null;
  lastClientName: string | null;
  apps: ConnectedApp[];
  /** Example requests to try, plain words. */
  examples: string[];
}

export interface OAuthConsentView {
  requestId: string;
  clientName: string;
  clientUri: string | null;
  /** The host Claude will send the user back to, shown on the page. */
  redirectHost: string;
  /** What the app may do, in plain words. */
  abilities: string[];
  userName: string;
  expiresAt: IsoDate;
}

export interface ConsentDecisionRequest {
  allow: boolean;
}

export interface ConsentDecisionResult {
  /** The client's redirect URI with `code` and `state` (or `error=access_denied`). */
  redirectTo: string;
}

// ---------------------------------------------------------------------------
// The JSON API
// ---------------------------------------------------------------------------

/** One endpoint: who may call it, its query string, body and answer. */
export interface Endpoint<A extends Access, Q, B, R> {
  access: A;
  query: Q;
  body: B;
  response: R;
}

type NoQuery = undefined;
type NoBody = undefined;

/**
 * Every JSON endpoint, keyed "METHOD /path". Path parameters are written `:name`.
 * The comment names the plugin file under src/web/api/ that serves it.
 */
export interface ApiEndpoints {
  // auth.ts
  'GET /api/session': Endpoint<'public', NoQuery, NoBody, SessionInfo>;
  'POST /api/auth/login': Endpoint<'public', NoQuery, LoginRequest, SessionInfo>;
  'POST /api/auth/logout': Endpoint<'viewer', NoQuery, NoBody, SessionInfo>;
  'POST /api/auth/password': Endpoint<'viewer', NoQuery, ChangePasswordRequest, OkResponse>;
  'GET /api/auth/invite/:token': Endpoint<'public', NoQuery, NoBody, InviteInfo>;
  'POST /api/auth/invite/accept': Endpoint<'public', NoQuery, AcceptInviteRequest, SessionInfo>;
  'POST /api/auth/reset-request': Endpoint<'public', NoQuery, ResetRequest, OkResponse>;

  // updates.ts
  'GET /api/updates': Endpoint<'viewer', UpdatesQuery, NoBody, UpdatesPage>;
  'POST /api/updates/read': Endpoint<'viewer', NoQuery, MarkReadRequest, UnreadCount>;

  // setup.ts
  'GET /api/setup': Endpoint<'owner', NoQuery, NoBody, SetupState>;
  'POST /api/setup/owner': Endpoint<'public', NoQuery, SetupOwnerRequest, SessionInfo>;
  'POST /api/setup/company': Endpoint<'owner', NoQuery, CompanySettingsInput, SetupState>;
  'POST /api/setup/email': Endpoint<'owner', NoQuery, EmailAccountInput, SetupState>;
  'POST /api/setup/claude': Endpoint<'owner', NoQuery, ClaudeSettingsInput, SetupState>;
  'POST /api/setup/approvers': Endpoint<'owner', NoQuery, SetupApproversRequest, SetupApproversResult>;
  'POST /api/setup/schedule': Endpoint<'owner', NoQuery, ScheduleInput, SetupState>;
  'POST /api/setup/skip': Endpoint<'owner', NoQuery, SetupSkipRequest, SetupState>;
  'POST /api/setup/finish': Endpoint<'owner', NoQuery, NoBody, SetupState>;
  'POST /api/setup/demo': Endpoint<'owner', NoQuery, NoBody, SessionInfo>;

  // settings.ts
  'GET /api/settings': Endpoint<'viewer', NoQuery, NoBody, SettingsView>;
  'GET /api/settings/mail-presets': Endpoint<'viewer', NoQuery, NoBody, MailPreset[]>;
  'PUT /api/settings/company': Endpoint<'owner', NoQuery, CompanySettingsInput, SettingsView>;
  'POST /api/settings/logo': Endpoint<'owner', NoQuery, LogoUploadRequest, SettingsView>;
  'DELETE /api/settings/logo': Endpoint<'owner', NoQuery, NoBody, SettingsView>;
  'PUT /api/settings/email': Endpoint<'owner', NoQuery, EmailAccountInput, SettingsView>;
  'POST /api/settings/email/test-send': Endpoint<'approver', NoQuery, TestSendRequest, TestResult>;
  'PUT /api/settings/claude': Endpoint<'owner', NoQuery, ClaudeSettingsInput, SettingsView>;
  'POST /api/settings/claude/test': Endpoint<'owner', NoQuery, NoBody, TestResult>;
  'PUT /api/settings/schedule': Endpoint<'owner', NoQuery, ScheduleInput, SettingsView>;
  'PUT /api/settings/limits': Endpoint<'owner', NoQuery, LimitsInput, SettingsView>;
  'PUT /api/settings/notifications': Endpoint<'owner', NoQuery, NotificationInput, SettingsView>;
  'GET /api/team': Endpoint<'viewer', NoQuery, NoBody, TeamView>;
  'POST /api/team': Endpoint<'owner', NoQuery, InviteRequest, InviteResult>;
  'PATCH /api/team/:id': Endpoint<'owner', NoQuery, UserPatch, TeamView>;
  'POST /api/team/:id/invite': Endpoint<'owner', NoQuery, NoBody, InviteResult>;
  'DELETE /api/team/:id': Endpoint<'owner', NoQuery, NoBody, TeamView>;
  'POST /api/demo/remove': Endpoint<'owner', NoQuery, NoBody, DemoRemoveResult>;

  // contacts.ts
  'GET /api/contacts': Endpoint<'viewer', ContactsQuery, NoBody, ContactsPage>;
  'GET /api/contacts/:id': Endpoint<'viewer', NoQuery, NoBody, ContactDetail>;
  'POST /api/contacts': Endpoint<'approver', NoQuery, ContactInput, ContactDetail>;
  'PATCH /api/contacts/:id': Endpoint<'approver', NoQuery, ContactPatch, ContactDetail>;
  'POST /api/contacts/:id/do-not-email': Endpoint<'approver', NoQuery, DoNotEmailRequest, ContactDetail>;
  'POST /api/contacts/import/preview': Endpoint<'approver', NoQuery, ImportPreviewRequest, ImportPreview>;
  'POST /api/contacts/import': Endpoint<'approver', NoQuery, ImportRequest, ImportResult>;

  // features.ts
  'GET /api/features': Endpoint<'viewer', NoQuery, NoBody, FeatureView[]>;
  'POST /api/features': Endpoint<'approver', NoQuery, FeatureInput, FeatureView>;
  'PATCH /api/features/:id': Endpoint<'approver', NoQuery, FeaturePatch, FeatureView>;
  'POST /api/features/:id/live': Endpoint<'approver', NoQuery, SetLiveRequest, FeatureView>;
  'DELETE /api/features/:id': Endpoint<'approver', NoQuery, NoBody, FeatureView[]>;
  'POST /api/features/discover': Endpoint<'approver', NoQuery, NoBody, DiscoverResult>;
  'POST /api/features/discover/accept': Endpoint<'approver', NoQuery, AcceptProposalsRequest, FeatureView[]>;

  // overview.ts
  'GET /api/overview': Endpoint<'viewer', NoQuery, NoBody, Overview>;
  'POST /api/sending/stop': Endpoint<'approver', NoQuery, StopAllRequest, SendingState>;
  'POST /api/sending/resume': Endpoint<'owner', NoQuery, ResumeAllRequest, SendingState>;

  // emails.ts
  'GET /api/emails': Endpoint<'viewer', EmailsQuery, NoBody, EmailsPage>;
  'GET /api/emails/:id': Endpoint<'viewer', NoQuery, NoBody, EmailDetail>;
  'GET /api/emails/:id/recipients': Endpoint<'viewer', RecipientsQuery, NoBody, RecipientsPage>;
  'POST /api/emails/draft-now': Endpoint<'approver', NoQuery, DraftNowRequest, DraftNowResult>;
  'PATCH /api/emails/:id': Endpoint<'approver', NoQuery, DraftEditsRequest, EmailDetail>;
  'POST /api/emails/:id/approve': Endpoint<'approver', NoQuery, ApproveRequest, EmailDetail>;
  'POST /api/emails/:id/reject': Endpoint<'approver', NoQuery, RejectRequest, EmailDetail>;
  'POST /api/emails/:id/request-approval': Endpoint<'approver', NoQuery, NoBody, ApprovalRequestResult>;
  'POST /api/emails/:id/test-send': Endpoint<'approver', NoQuery, NoBody, TestResult>;
  'POST /api/emails/:id/pause': Endpoint<'approver', NoQuery, PauseRequest, EmailDetail>;
  'POST /api/emails/:id/resume': Endpoint<'approver', NoQuery, ResumeRequest, EmailDetail>;
  'POST /api/emails/:id/cancel': Endpoint<'approver', NoQuery, CancelRequest, EmailDetail>;

  // push.ts
  'GET /api/push/key': Endpoint<'viewer', NoQuery, NoBody, PushKey>;
  'POST /api/push/subscribe': Endpoint<'viewer', NoQuery, PushSubscribeRequest, OkResponse>;
  'POST /api/push/unsubscribe': Endpoint<'viewer', NoQuery, PushUnsubscribeRequest, OkResponse>;
  'POST /api/push/test': Endpoint<'viewer', NoQuery, NoBody, TestResult>;

  // inbox.ts
  'GET /api/inbox': Endpoint<'viewer', InboxQuery, NoBody, InboxPage>;
  'GET /api/inbox/status': Endpoint<'viewer', NoQuery, NoBody, MailboxStatus>;
  'POST /api/inbox/check-now': Endpoint<'approver', NoQuery, NoBody, InboxCheckResult>;
  'POST /api/inbox/test-connection': Endpoint<'owner', NoQuery, TestInboxRequest, TestResult>;
  'GET /api/inbox/threads/:id': Endpoint<'viewer', NoQuery, NoBody, ThreadDetail>;
  'PUT /api/inbox/threads/:id/draft': Endpoint<'approver', NoQuery, SaveReplyDraftRequest, ThreadDetail>;
  'POST /api/inbox/threads/:id/suggest': Endpoint<'approver', NoQuery, NoBody, ThreadDetail>;
  'POST /api/inbox/threads/:id/send': Endpoint<'approver', NoQuery, SendReplyRequest, ThreadDetail>;
  'POST /api/inbox/threads/:id/done': Endpoint<'approver', NoQuery, MarkDoneRequest, ThreadDetail>;
  'POST /api/inbox/threads/:id/do-not-email': Endpoint<'approver', NoQuery, DoNotEmailRequest, ThreadDetail>;

  // connect.ts
  'GET /api/connect': Endpoint<'viewer', NoQuery, NoBody, ConnectView>;
  'DELETE /api/connect/apps/:id': Endpoint<'owner', NoQuery, NoBody, ConnectView>;
  'GET /api/oauth/requests/:id': Endpoint<'viewer', NoQuery, NoBody, OAuthConsentView>;
  'POST /api/oauth/requests/:id/decision': Endpoint<'viewer', NoQuery, ConsentDecisionRequest, ConsentDecisionResult>;
}

export type ApiEndpointKey = keyof ApiEndpoints;

/** "GET /api/emails/:id" → "GET". */
export type MethodOf<K extends string> = K extends `${infer M} ${string}` ? M : never;

/** "GET /api/emails/:id" → "/api/emails/:id". */
export type PathOf<K extends string> = K extends `${string} ${infer P}` ? P : never;

/** "/api/emails/:id/recipients" → { id: string | number }. */
export type PathParams<P extends string> = P extends `${string}:${infer Name}/${infer Rest}`
  ? { [K in Name]: string | number } & PathParams<`/${Rest}`>
  : P extends `${string}:${infer Name}`
    ? { [K in Name]: string | number }
    : Record<never, never>;

/**
 * Endpoints that answer with something other than JSON. Same roles and sessions;
 * GET only, so no CSRF header is needed.
 */
export interface RawEndpoints {
  /** Email preview for a sandboxed iframe (text/html, own strict CSP). `size`: "desktop" (600 px) or "phone" (375 px). */
  'GET /api/emails/:id/preview': { access: 'viewer'; query: { size: 'desktop' | 'phone' }; contentType: 'text/html' };
  /** Sanitised HTML of an incoming message for a sandboxed iframe. Remote images only with `images=1`. */
  'GET /api/inbox/messages/:id/html': { access: 'viewer'; query: { images?: '1' }; contentType: 'text/html' };
  /** A picture that "Find features" proposed, fetched from the website under the site's rules. `s` signs `u`. JPEG, PNG, WebP, GIF or AVIF only. */
  'GET /api/features/picture': { access: 'approver'; query: { u: string; s: string }; contentType: 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif' | 'image/avif' };
  /** The contacts as CSV, in the v1 import format. */
  'GET /api/contacts/export': { access: 'owner'; query: ContactsExportQuery; contentType: 'text/csv' };
  /** The company logo. */
  'GET /brand/logo': { access: 'public'; query: { v?: string }; contentType: 'image/png' | 'image/jpeg' };
  /** Web app manifest with the company's name and colour. */
  'GET /manifest.webmanifest': { access: 'public'; query: undefined; contentType: 'application/manifest+json' };
}

// ---------------------------------------------------------------------------
// App routes (ui/pages)
// ---------------------------------------------------------------------------

export type UiRoute =
  | '/'
  | '/login'
  | '/welcome/:token'
  | '/setup'
  | '/setup/:step'
  | '/inbox'
  | '/inbox/:threadId'
  | '/emails'
  | '/emails/:id'
  | '/contacts'
  | '/contacts/import'
  | '/contacts/:id'
  | '/features'
  | '/features/discover'
  | '/updates'
  | '/settings'
  | '/settings/:section'
  | '/connect'
  | '/connect/allow'
  | '/connect/guide'
  | '/account';

export type SettingsSection =
  | 'company'
  | 'email'
  | 'claude'
  | 'schedule'
  | 'team'
  | 'limits'
  | 'notifications'
  | 'connected-apps'
  | 'sending';
