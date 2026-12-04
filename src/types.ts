/**
 * Shared domain types. Every module imports its data shapes from here,
 * so the reader, writer, sender and the three front doors (CLI, web, MCP) agree.
 */

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

// ---------------------------------------------------------------------------
// Feature register (config/features.yaml)
// ---------------------------------------------------------------------------

export type FeatureStatus = 'live' | 'beta' | 'hidden';

/** An image a person has cleared for use in emails. Only these can appear in an email. */
export interface FeatureImage {
  id: string;
  url: string;
  alt: string;
  /** Who owns the image, e.g. "Our team (screenshot)". */
  owner: string;
  license: 'owned' | 'licensed';
  showsPeople: boolean;
  /** True when every person shown signed a release. */
  peopleRelease: boolean;
  aiMade: boolean;
  /** File size if known; otherwise the reader checks it over the network. */
  bytes: number | null;
}

export interface Feature {
  id: string;
  name: string;
  /** Public page about the feature, on the site's own domain. */
  url: string;
  status: FeatureStatus;
  /** Segment ids that may receive emails about this feature. */
  audience: string[];
  /** 1 (normal) to 3 (feature more often). */
  priority: number;
  angleHint: string | null;
  images: FeatureImage[];
}

/** When a feature last went to a segment (from approved or sent campaigns). */
export interface FeatureHistory {
  featureId: string;
  segment: string;
  at: string;
}

// ---------------------------------------------------------------------------
// Website reading
// ---------------------------------------------------------------------------

export interface PageImage {
  url: string;
  alt: string;
  source: 'og' | 'img';
}

export interface PageContent {
  /** URL that was requested. */
  url: string;
  /** URL after redirects. */
  finalUrl: string;
  title: string;
  description: string;
  headings: string[];
  /** Main readable text, whitespace collapsed. Quotes in facts must appear in it word for word. */
  text: string;
  images: PageImage[];
  lang: string | null;
  /** True when the text was cut to the size limit. */
  truncated: boolean;
}

// ---------------------------------------------------------------------------
// Contacts, consent and the "do not email" list
// ---------------------------------------------------------------------------

export type ConsentStatus = 'granted' | 'withdrawn' | 'none';
export type ConsentMethod = 'form' | 'written_reply' | 'other';

export interface ContactInput {
  email: string;
  name?: string | null;
  company?: string | null;
  role?: string | null;
  segment: string;
  country?: string | null;
  /** Where we got the contact. */
  source?: string | null;
  lastActivityAt?: string | null;
}

export interface Contact {
  id: number;
  email: string;
  emailHash: string;
  name: string | null;
  company: string | null;
  role: string | null;
  segment: string;
  country: string | null;
  source: string | null;
  lastActivityAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConsentInput {
  status: ConsentStatus;
  noticeVersion?: string | null;
  /** Exact wording of the tick-box or request the person agreed to. */
  wording?: string | null;
  method?: ConsentMethod | null;
  /** Page address or event where consent was given. */
  where?: string | null;
  consentedAt?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  /** Link to or reference for the proof (saved reply, form record). */
  proof?: string | null;
  topics?: string[];
}

export interface ConsentRecord {
  contactId: number;
  status: ConsentStatus;
  noticeVersion: string | null;
  wording: string | null;
  method: ConsentMethod | null;
  where: string | null;
  consentedAt: string | null;
  ip: string | null;
  userAgent: string | null;
  proof: string | null;
  topics: string[];
  withdrawnAt: string | null;
  withdrawalMethod: string | null;
  updatedAt: string;
}

export type SuppressionReason =
  | 'unsubscribed'
  | 'hard_bounce'
  | 'complaint'
  | 'manual'
  | 'remove_me_reply'
  | 'erased';

export interface EligibleRecipient {
  contactId: number;
  email: string;
  name: string | null;
  consentAt: string | null;
}

export interface AudienceRow {
  segment: string;
  total: number;
  granted: number;
  withdrawn: number;
  none: number;
  suppressed: number;
  /** Granted and not on the "do not email" list. */
  sendable: number;
}

// ---------------------------------------------------------------------------
// Campaigns
// ---------------------------------------------------------------------------

export type CampaignStatus =
  | 'draft' // passed QA, approval not requested yet
  | 'blocked' // failed QA; a person must edit it
  | 'pending_approval'
  | 'approved' // recipients locked; waiting for the send slot
  | 'sending'
  | 'paused' // stopped by a safety limit or a person
  | 'sent'
  | 'rejected'
  | 'expired'
  | 'cancelled'
  | 'failed';

/** A fact taken from our own page, with the exact words that support it. */
export interface Fact {
  id: string;
  fact: string;
  quote: string;
}

/** Which facts support a sentence of the email. */
export interface ClaimLink {
  sentence: string;
  factIds: string[];
}

export interface ImageRef {
  id: string;
  url: string;
  alt: string;
}

/** Exactly what readers see. Approval locks a hash of this. */
export interface EmailContent {
  subject: string;
  preheader: string;
  /** Three short paragraphs of plain text. No links, no HTML. */
  paragraphs: string[];
  linkText: string;
  /** The feature page. Tracking is added when the email is built. */
  linkUrl: string;
  image: ImageRef | null;
}

export type QaLevel = 'block' | 'fix' | 'warn' | 'info';

export interface QaIssue {
  level: QaLevel;
  code: string;
  message: string;
}

export interface AiReview {
  verdict: 'pass' | 'fix' | 'block';
  issues: string[];
  model: string;
}

export interface QaResult {
  verdict: 'pass' | 'fix' | 'block';
  checks: QaIssue[];
  ai: AiReview | null;
  checkedAt: string;
}

export interface NewCampaign extends EmailContent {
  runId: number | null;
  featureId: string;
  segment: string;
  status: CampaignStatus;
  facts: Fact[];
  claimMap: ClaimLink[];
  qa: QaResult;
  /** Model id, "offline-template", "mcp-client" or "person". */
  writer: string;
}

export interface Campaign extends NewCampaign {
  id: number;
  contentHash: string;
  createdAt: string;
  updatedAt: string;
  approvalRequestedAt: string | null;
  expiresAt: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  decisionNote: string | null;
  sendAt: string | null;
  nextWaveAt: string | null;
  sentAt: string | null;
  pausedReason: string | null;
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export type RecipientStatus = 'queued' | 'sent' | 'failed' | 'skipped';

export interface Recipient {
  campaignId: number;
  contactId: number;
  email: string;
  firstName: string | null;
  consentAt: string | null;
  wave: 1 | 2;
  status: RecipientStatus;
  attempts: number;
  messageId: string | null;
  error: string | null;
  sentAt: string | null;
  localDay: string | null;
  /** Set while a send is in progress; see Store.claimRecipient. */
  claimedAt: string | null;
}

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

export interface OutgoingMessage {
  from: string;
  to: string;
  replyTo: string | null;
  subject: string;
  html: string;
  text: string;
  headers: Record<string, string>;
}

export interface SendResult {
  messageId: string;
}

export interface Transport {
  readonly name: string;
  send(message: OutgoingMessage): Promise<SendResult>;
  close?(): Promise<void>;
}

/** Thrown by a transport. `permanent` means retrying will not help (for example 550 user unknown). */
export class TransportError extends Error {
  /**
   * `permanent`: this message to this recipient will never go through. `setup`: the problem is our
   * own mail setup (sign-in, connection, sender address), not the recipient, so it would fail for
   * everyone and the recipient is not to blame.
   */
  constructor(
    message: string,
    readonly permanent: boolean,
    readonly responseCode: number | null = null,
    readonly setup: boolean = false,
  ) {
    super(message);
    this.name = 'TransportError';
  }
}

export type EmailEventType =
  | 'hard_bounce'
  | 'soft_bounce'
  | 'complaint'
  | 'delivery'
  | 'unsubscribe'
  | 'click';

export interface CampaignStats {
  total: number;
  queued: number;
  sent: number;
  failed: number;
  skipped: number;
  hardBounces: number;
  complaints: number;
  unsubscribes: number;
  clicks: number;
  uniqueClicks: number;
}

// ---------------------------------------------------------------------------
// Runs, AI calls and the audit trail
// ---------------------------------------------------------------------------

export type RunKind = 'weekly' | 'manual' | 'mcp';
export type RunStatus = 'running' | 'ok' | 'blocked' | 'skipped' | 'failed';

export interface LlmCallRecord {
  runId: number | null;
  campaignId: number | null;
  step: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  ok: boolean;
  error: string | null;
  /** Stored for the audit trail. Never contains contact data. */
  input?: unknown;
  output?: unknown;
}

export interface AuditEntry {
  id: number;
  actor: string;
  action: string;
  campaignId: number | null;
  detail: unknown;
  createdAt: string;
}
