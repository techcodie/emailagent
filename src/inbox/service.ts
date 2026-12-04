/**
 * The inbox service: threads, suggested answers and sending replies. Used by the app's API, the
 * fetch job and Claude's tools, so the rules (only the thread's contact, never Do not email, a
 * person presses Send) hold for every caller.
 */
import type {
  ContactListItem,
  InboxCheckResult,
  InboxFilter,
  InboxPage,
  InboxQuery,
  MailboxStatus,
  TestInboxRequest,
  TestResult,
  ThreadDetail,
} from '../api/contract.js';
import type { AuthUser } from '../auth/types.js';
import type { ImapSettings } from '../config.js';
import { firstNameOf } from '../email/render.js';
import { RunBudget } from '../llm/client.js';
import type { Runtime } from '../runtime.js';
import { readSetting } from '../settings/store.js';
import { emailHash } from '../util/crypto.js';
import { nextCronRun } from '../util/time.js';
import { cleanIncomingText } from './clean.js';
import { ourEmailText, runFetch, siteFacts } from './fetch.js';
import { ImapMailbox } from './imap-mailbox.js';
import { MailboxError, type Mailbox } from './mailbox.js';
import { buildReply, composeRaw, deliverReply, replyParts, saveToSent } from './send.js';
import {
  countThreads,
  getThreadRow,
  listThreadRows,
  threadMessages,
  toListItem,
  toThreadMessage,
  updateThread,
  type ThreadRow,
} from './threads.js';
import { triageReply } from './triage.js';

export class InboxError extends Error {
  constructor(
    readonly code: 'not_found' | 'do_not_email' | 'empty' | 'rate_limited' | 'mail_failed' | 'off',
    message: string,
  ) {
    super(message);
    this.name = 'InboxError';
  }
}

// ---------------------------------------------------------------------------
// The mailbox in use (tests swap in a MemoryMailbox)
// ---------------------------------------------------------------------------

export type MailboxFactory = (rt: Runtime, settings: ImapSettings) => Mailbox;

const realMailbox: MailboxFactory = (rt, settings) => new ImapMailbox(settings, { allowPrivate: rt.cfg.site.allowPrivateFetch });
let mailboxFactory: MailboxFactory = realMailbox;

/** Tests pass a factory returning a MemoryMailbox; null restores IMAP. */
export function setMailboxFactory(factory: MailboxFactory | null): void {
  mailboxFactory = factory ?? realMailbox;
}

function openMailbox(rt: Runtime): Mailbox | null {
  if (rt.demo || !rt.cfg.mail.imap) return null;
  return mailboxFactory(rt, rt.cfg.mail.imap);
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const FILTERS: readonly InboxFilter[] = ['needs_reply', 'interested', 'all', 'done'];

export function listThreads(rt: Runtime, q: InboxQuery): InboxPage {
  const filter = q.filter && FILTERS.includes(q.filter) ? q.filter : 'needs_reply';
  const limit = Math.min(Math.max(Math.trunc(Number(q.limit ?? 30)) || 30, 1), 100);
  const search = q.q?.trim().slice(0, 100) || null;
  const { rows, nextCursor } = listThreadRows(rt.store, { filter, search, cursor: q.cursor ?? null, limit });
  return {
    items: rows.map((t) => toListItem(rt.store, t)),
    nextCursor,
    counts: countThreads(rt.store),
    mailbox: mailboxStatus(rt),
  };
}

export function getThread(rt: Runtime, id: number, opts: { markRead: boolean }): ThreadDetail | null {
  const thread = getThreadRow(rt.store, id);
  if (!thread) return null;
  if (opts.markRead && thread.unread) updateThread(rt.store, id, { unread: false });
  return detail(rt, id, null);
}

/** The editor preview signs with the person who is looking ("Best wishes, Anil"). */
export function withSignOff(rt: Runtime, d: ThreadDetail, userName: string): ThreadDetail {
  const thread = getThreadRow(rt.store, d.thread.id);
  if (!thread) return d;
  return { ...d, signOff: replyParts(rt.store, rt.cfg, thread, userName).signOff };
}

function requireThread(rt: Runtime, id: number): ThreadRow {
  const thread = getThreadRow(rt.store, id);
  if (!thread) throw new InboxError('not_found', 'That conversation does not exist.');
  return thread;
}

function detail(rt: Runtime, id: number, userName: string | null): ThreadDetail {
  const thread = requireThread(rt, id);
  const item = toListItem(rt.store, thread);
  const parts = replyParts(rt.store, rt.cfg, thread, userName ?? 'The team');
  const reason = cannotSendReason(rt, thread);
  return {
    thread: item,
    messages: threadMessages(rt.store, id).map(toThreadMessage),
    suggestion: thread.suggestion,
    greeting: parts.greeting,
    signOff: userName ? parts.signOff : ['Best wishes,', '(your first name)', rt.cfg.platform.name].join('\n'),
    canSend: reason === null,
    cannotSendReason: reason,
    contact: contactItem(rt, thread),
  };
}

function cannotSendReason(rt: Runtime, thread: ThreadRow): string | null {
  if (!thread.contactEmail) return 'This conversation has no address to answer.';
  if (rt.store.isSuppressedHash(emailHash(thread.contactEmail))) return 'This person is on the Do not email list, so no reply can be sent.';
  if (rt.store.sendingStopped().stopped) return 'All sending is stopped. Switch sending back on in Settings to reply.';
  return null;
}

function contactItem(rt: Runtime, thread: ThreadRow): ContactListItem | null {
  if (thread.contactId === null) return null;
  const c = rt.store.getContact(thread.contactId);
  if (!c) return null;
  const consent = rt.store.getConsent(c.id);
  const suppressed = rt.store.isSuppressedHash(c.emailHash);
  const lastSent = rt.store.findLatestSentRecipientByEmail(c.email);
  return {
    id: c.id,
    name: c.name,
    email: c.email,
    company: c.company,
    segment: c.segment,
    segmentLabel: rt.cfg.segments.find((s) => s.id === c.segment)?.label ?? c.segment,
    standing: suppressed ? 'do_not_email' : consent?.status === 'granted' ? 'can_email' : 'kept_only',
    consentAt: consent?.status === 'granted' ? consent.consentedAt : null,
    lastEmailedAt: lastSent?.sentAt ?? null,
    lastReplyLabel: thread.label,
  };
}

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

const TEXT_MAX = 4000;

export function saveReplyDraft(rt: Runtime, threadId: number, text: string, actor: string): ThreadDetail {
  requireThread(rt, threadId);
  const clean = text.trim().slice(0, TEXT_MAX);
  updateThread(rt.store, threadId, {
    suggestion: clean ? { text: clean, by: 'person', usedFacts: [], note: null, updatedAt: rt.now().toISOString() } : null,
  });
  rt.store.audit(actor, 'reply.draft', null, { threadId });
  return detail(rt, threadId, null);
}

/** Asks Claude (or the rules) again for the newest incoming message. */
export async function suggestReply(rt: Runtime, threadId: number, actor: string): Promise<ThreadDetail> {
  const thread = requireThread(rt, threadId);
  const messages = threadMessages(rt.store, threadId);
  const incoming = [...messages].reverse().find((m) => m.direction === 'in');
  if (!incoming) throw new InboxError('empty', 'There is no reply to answer in this conversation yet.');
  const contact = thread.contactId === null ? null : rt.store.getContact(thread.contactId);
  const names = [contact?.name ?? '', incoming.fromName ?? ''].filter(Boolean);
  const cleanText = cleanIncomingText(incoming.text, names);
  const budget = rt.llm ? new RunBudget(rt.cfg.llm.runBudgetInr, rt.cfg.llm.usdInr) : null;
  const result = await triageReply(
    { cleanText, ourEmailText: ourEmailText(rt.store, threadId, names), facts: siteFacts(rt.store, thread.campaignId), campaignId: thread.campaignId },
    { cfg: rt.cfg, store: rt.store, llm: rt.llm, budget, now: rt.now() },
  );
  const suggestion = result.suggestion ?? {
    text: 'Thank you for your reply. Let me check and come back to you shortly.',
    by: 'template' as const,
    usedFacts: [],
    note: null,
    updatedAt: rt.now().toISOString(),
  };
  updateThread(rt.store, threadId, { suggestion });
  rt.store.audit(actor, 'reply.suggest', null, { threadId, by: suggestion.by });
  return detail(rt, threadId, null);
}

/** Replies sent per person in the last hour: 30 from the app, 10 from a connected Claude. */
const sentLog = new Map<string, number[]>();
const HOUR_MS = 3_600_000;

function checkRate(rt: Runtime, key: string, max: number): void {
  const now = rt.now().getTime();
  const recent = (sentLog.get(key) ?? []).filter((t) => now - t < HOUR_MS);
  if (recent.length >= max) {
    sentLog.set(key, recent);
    throw new InboxError('rate_limited', `That is ${max} replies in the last hour. Please wait a little before sending more.`);
  }
  recent.push(now);
  sentLog.set(key, recent);
}

/** For tests: forget the hourly counts. */
export function resetReplyRateLimits(): void {
  sentLog.clear();
}

export async function sendReply(rt: Runtime, threadId: number, text: string, by: { user: AuthUser; via: 'app' | 'claude' }): Promise<ThreadDetail> {
  const thread = requireThread(rt, threadId);
  const body = text.trim();
  if (!body) throw new InboxError('empty', 'Please write the answer before sending.');
  if (body.length > TEXT_MAX) throw new InboxError('empty', 'That answer is too long. Please keep it under 4,000 characters.');
  const reason = cannotSendReason(rt, thread);
  if (reason) throw new InboxError(rt.store.isSuppressedHash(emailHash(thread.contactEmail)) ? 'do_not_email' : 'off', reason);
  checkRate(rt, `${by.via}:${by.user.id}`, by.via === 'app' ? 30 : 10);

  const replyTo = replyToAddress(rt);
  const built = buildReply(rt.store, rt.cfg, thread, body, { userName: by.user.name, replyTo });
  const actor = by.via === 'app' ? `app (${by.user.name})` : `claude for ${by.user.name}`;
  try {
    await deliverReply({ store: rt.store, cfg: rt.cfg, transport: rt.transport, now: rt.now() }, thread, built, by.user.name);
  } catch {
    throw new InboxError('mail_failed', 'The reply could not be sent. Check the email account in Settings and try again.');
  }
  rt.store.audit(actor, 'reply.sent', thread.campaignId, { threadId, contactId: thread.contactId, via: by.via });
  if (shouldSaveToSent(rt)) {
    const mailbox = openMailbox(rt);
    if (mailbox) void composeRaw(built, rt.now()).then((raw) => saveToSent(mailbox, raw));
  }
  return detail(rt, threadId, by.user.name);
}

/** Gmail saves sent mail itself and SES has no mailbox of ours; file mode sends nothing. */
function shouldSaveToSent(rt: Runtime): boolean {
  if (rt.cfg.mail.transport !== 'smtp' || !rt.cfg.mail.imap) return false;
  const preset = mailPreset(rt);
  const imapHost = rt.cfg.mail.imap.host.toLowerCase();
  const smtpUrl = (rt.cfg.mail.smtpUrl ?? '').toLowerCase();
  const gmail = preset === 'gmail' || /(^|\.)(gmail|googlemail)\.com$/.test(imapHost);
  const ses = preset === 'ses' || smtpUrl.includes('.amazonaws.com');
  return !gmail && !ses;
}

function mailPreset(rt: Runtime): string | null {
  const fromEnv = rt.env.MAIL_PRESET?.trim();
  if (fromEnv) return fromEnv;
  try {
    return readSetting(rt.store, rt.cfg.tokenSecret, 'MAIL_PRESET');
  } catch {
    return null;
  }
}

/** With SES the replies must come back to the inbox we read. */
function replyToAddress(rt: Runtime): string | null {
  const imapUser = rt.cfg.mail.imap?.user ?? '';
  if (mailPreset(rt) === 'ses' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(imapUser)) return imapUser;
  return rt.cfg.mail.replyTo;
}

export function setThreadDone(rt: Runtime, threadId: number, done: boolean, actor: string): ThreadDetail {
  requireThread(rt, threadId);
  updateThread(rt.store, threadId, done ? { done: true, needsReply: false, unread: false } : { done: false });
  rt.store.audit(actor, 'thread.done', null, { threadId, done });
  return detail(rt, threadId, null);
}

export function threadDoNotEmail(rt: Runtime, threadId: number, note: string | null, actor: string): ThreadDetail {
  const thread = requireThread(rt, threadId);
  const detailNote = note?.trim().slice(0, 300) || 'Marked in the inbox';
  rt.store.tx(() => {
    if (thread.contactId !== null) rt.store.withdrawConsent(thread.contactId, 'other');
    const added = rt.store.suppress({ email: thread.contactEmail }, 'manual', detailNote, 'inbox');
    if (added) rt.store.audit(actor, 'suppression.add', thread.campaignId, { contactId: thread.contactId, reason: 'manual', threadId });
  });
  updateThread(rt.store, threadId, { needsReply: false, suggestion: null });
  return detail(rt, threadId, null);
}

// ---------------------------------------------------------------------------
// The mailbox
// ---------------------------------------------------------------------------

let running: Promise<InboxCheckResult> | null = null;

/** Reads new mail now. Two calls at once share one run. */
export async function checkMailboxNow(rt: Runtime): Promise<InboxCheckResult> {
  if (running) return running;
  const mailbox = openMailbox(rt);
  if (!mailbox) return { newMessages: 0, newThreads: 0, mailbox: mailboxStatus(rt) };
  running = (async () => {
    try {
      const r = await runFetch(rt, mailbox);
      return { ...r, mailbox: mailboxStatus(rt) };
    } catch {
      return { newMessages: 0, newThreads: 0, mailbox: mailboxStatus(rt) };
    } finally {
      running = null;
    }
  })();
  return running;
}

export function mailboxStatus(rt: Runtime): MailboxStatus {
  const store = rt.store;
  const lastCheckAt = store.getMeta('imap_last_check_at');
  const lastOkAt = store.getMeta('imap_last_ok_at');
  const failures = Number(store.getMeta('imap_failures') ?? '0');
  if (rt.demo) {
    return { mode: 'demo', connected: true, failing: false, lastCheckAt, lastOkAt, nextCheckAt: null, message: 'Demo data: no real mailbox is read.' };
  }
  if (!rt.cfg.mail.imap) {
    return { mode: 'off', connected: false, failing: false, lastCheckAt, lastOkAt, nextCheckAt: null, message: 'No inbox is connected yet.' };
  }
  const next = nextCronRun('*/2 * * * *', rt.cfg.schedule.timezone, rt.now());
  return {
    mode: 'imap',
    connected: lastOkAt !== null && failures === 0,
    failing: failures >= 3,
    lastCheckAt,
    lastOkAt,
    nextCheckAt: next ? next.toISOString() : null,
    message: failures > 0 ? (store.getMeta('imap_last_error') ?? 'The inbox could not be read just now.') : null,
  };
}

/** "Check the inbox connection": signs in and opens the folder, with the form's values when given. */
export async function testMailbox(rt: Runtime, imap?: TestInboxRequest['imap']): Promise<TestResult> {
  const settings = imap ? fromForm(rt, imap) : rt.cfg.mail.imap;
  if (!settings) return { ok: false, message: 'No inbox is set up yet.', hint: 'Fill in the inbox server, user name and password first.' };
  if (!settings.pass) return { ok: false, message: 'The inbox password is missing.', hint: 'Type the password (or app password) and try again.' };
  const mailbox = mailboxFactory(rt, settings);
  try {
    await mailbox.connect();
    return { ok: true, message: 'The inbox connection works. Replies will show up in the Inbox.', hint: null };
  } catch (err) {
    const message = err instanceof MailboxError ? err.message : 'The inbox could not be reached.';
    const hint =
      err instanceof MailboxError && err.auth
        ? 'Gmail and Zoho need an app password, not your normal password. Microsoft 365 often blocks this kind of sign-in; ask your IT person.'
        : 'Check the server name, the port (usually 993) and the security setting.';
    return { ok: false, message, hint };
  } finally {
    await mailbox.close().catch(() => undefined);
  }
}

function fromForm(rt: Runtime, imap: NonNullable<TestInboxRequest['imap']>): ImapSettings {
  const saved = rt.cfg.mail.imap;
  const smtp = smtpCredentials(rt.cfg.mail.smtpUrl);
  const user = imap.sameAsSmtp ? smtp.user : imap.username;
  const pass = imap.sameAsSmtp ? smtp.pass : (imap.password ?? (saved && saved.user === imap.username ? saved.pass : ''));
  return {
    host: imap.host.trim(),
    port: imap.port,
    secure: imap.security === 'tls',
    user,
    pass,
    folder: imap.folder?.trim() || 'INBOX',
  };
}

function smtpCredentials(url: string | null): { user: string; pass: string } {
  if (!url) return { user: '', pass: '' };
  try {
    const u = new URL(url);
    return { user: decodeURIComponent(u.username), pass: decodeURIComponent(u.password) };
  } catch {
    return { user: '', pass: '' };
  }
}

/** The first name shown in an update, never the address. */
export function contactFirstName(rt: Runtime, contactId: number | null): string | null {
  if (contactId === null) return null;
  return firstNameOf(rt.store.getContact(contactId)?.name ?? null);
}
