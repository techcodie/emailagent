/**
 * One fetch run (every 2 minutes and "Check now"): reads new mail, keeps only what belongs to this
 * work, threads it, reads bounces, labels replies and drafts answers. Never marks mail as read.
 */
import type { InboxLabel } from '../api/contract.js';
import type { Store } from '../db/store.js';
import { firstNameOf } from '../email/render.js';
import { RunBudget } from '../llm/client.js';
import type { Runtime } from '../runtime.js';
import type { Campaign, Recipient } from '../types.js';
import { publishUpdate } from '../updates/publish.js';
import { log } from '../util/log.js';
import { localDay } from '../util/time.js';
import { applyDeliveryReport, readDeliveryReport } from './bounces.js';
import { cleanIncomingText } from './clean.js';
import { MailboxError, type Mailbox, type RawMail } from './mailbox.js';
import { matchIncoming, type MailMatch } from './match.js';
import { parseMail, type ParsedIncoming } from './parse.js';
import { autoReplyKind, isUnsubscribeRequest, ruleSummary } from './rules.js';
import { createThread, findCampaignThread, getThreadRow, insertMessage, messageExists, newestOpenThread, threadMessages, updateThread } from './threads.js';
import { triageReply, type SiteFact } from './triage.js';

export const FIRST_RUN_DAYS = 14;
const AUTH_FAILURES = 'imap_auth_failures';

/**
 * Minutes the 2-minute job waits after the mail server refused the password: 30 after the first
 * refusal, then 60. Providers lock an account after many failed sign-ins, and it is usually the
 * account the weekly email is sent from. "Check now" and saving the email account try at once.
 */
export function authBackoffMinutes(store: Store): number {
  const refused = Number(store.getMeta(AUTH_FAILURES) ?? '0');
  return refused === 0 ? 0 : refused === 1 ? 30 : 60;
}

/** Called when the email account settings are saved: the new password is tried at once. */
export function clearAuthBackoff(store: Store): void {
  store.deleteMeta(AUTH_FAILURES);
}
export const MAX_PER_RUN = 200;
const BATCH = 25;
const OPEN_THREAD_DAYS = 30;
const FAILING_AFTER = 3;
const DAY_MS = 86_400_000;

const MAYBE_STOP = 'May be asking to stop emails: please read it, and press Do not email if so.';

export const LABEL_WORDS: Record<InboxLabel, string> = {
  interested: 'interested',
  question: 'has a question',
  wants_call: 'wants a call',
  not_interested: 'not interested',
  unsubscribe_request: 'asked to stop emails',
  out_of_office: 'out of office',
  auto_reply_or_bounce: 'automatic reply',
  other: 'replied',
};

export interface FetchResult {
  newMessages: number;
  newThreads: number;
}

type Outcome = 'known' | 'dropped' | 'bounce' | 'message' | 'thread';

/** Reads the mailbox once. Throws (after recording the failure) when it cannot be read. */
export async function runFetch(rt: Runtime, mailbox: Mailbox): Promise<FetchResult> {
  const { store } = rt;
  const now = rt.now();
  store.setMeta('imap_last_check_at', now.toISOString());
  const result: FetchResult = { newMessages: 0, newThreads: 0 };
  try {
    await mailbox.connect();
    let cursor = await startUid(store, mailbox, now);
    const validity = mailbox.uidValidity();
    let connected = true;
    const budget = rt.llm ? new RunBudget(rt.cfg.llm.runBudgetInr, rt.cfg.llm.usdInr) : null;
    let processed = 0;
    // Small batches keep memory low on a small server, even when many large emails arrive at once.
    while (cursor !== null && processed < MAX_PER_RUN) {
      if (!connected) {
        await mailbox.connect();
        connected = true;
        // The folder was renumbered meanwhile: the next run starts again from 14 days.
        if (mailbox.uidValidity() !== validity) break;
      }
      const want = Math.min(BATCH, MAX_PER_RUN - processed);
      const batch = await mailbox.fetchSince(cursor, want);
      // Claude may take minutes over a batch, and an IMAP connection with nothing to do meanwhile
      // times out. So the batch is read first and the mailbox closed while it is sorted.
      await mailbox.close();
      connected = false;
      if (batch.length === 0) break;
      for (const raw of batch) {
        const outcome = await ingestSafely(rt, raw, budget);
        if (outcome === 'message' || outcome === 'thread') result.newMessages += 1;
        if (outcome === 'thread') result.newThreads += 1;
        store.setMeta('imap_last_uid', String(Math.max(raw.uid, Number(store.getMeta('imap_last_uid') ?? '0'))));
        cursor = Math.max(cursor, raw.uid);
        processed += 1;
      }
      // A short batch was the last one: no need to sign in again only to find nothing.
      if (batch.length < want) break;
    }
    recordSuccess(rt);
    return result;
  } catch (err) {
    recordFailure(rt, err);
    throw err;
  } finally {
    await mailbox.close().catch(() => undefined);
  }
}

/**
 * Where to read from: after the last UID seen, or, on the first run and after the server
 * renumbered the folder, from the first message of the last 14 days. Null: nothing to read.
 */
async function startUid(store: Store, mailbox: Mailbox, now: Date): Promise<number | null> {
  const validity = mailbox.uidValidity();
  const saved = store.getMeta('imap_uid_validity');
  const lastUid = Number(store.getMeta('imap_last_uid') ?? '0');
  if (saved === validity && lastUid > 0) return lastUid;
  if (saved !== validity) store.setMeta('imap_last_uid', '0');
  store.setMeta('imap_uid_validity', validity);
  const uids = await mailbox.searchSince(new Date(now.getTime() - FIRST_RUN_DAYS * DAY_MS));
  return uids.length === 0 ? null : Math.min(...uids) - 1;
}

/** One bad message never stops the run: it is logged (no content) and skipped. */
async function ingestSafely(rt: Runtime, raw: RawMail, budget: RunBudget | null): Promise<Outcome> {
  try {
    return await ingest(rt, raw, budget);
  } catch (err) {
    log.warn('inbox message skipped', { uid: raw.uid, error: err instanceof Error ? err.name : 'unknown' });
    return 'dropped';
  }
}

export async function ingest(rt: Runtime, raw: RawMail, budget: RunBudget | null): Promise<Outcome> {
  const { store } = rt;
  const mail = await parseMail(raw.source);
  // Fetched before (a renumbered folder, or "Check now" twice).
  if (mail.messageId && messageExists(store, mail.messageId)) return 'known';
  if (mail.isDeliveryReport) {
    const report = readDeliveryReport(mail.reportText);
    if (report) applyDeliveryReport(store, report);
    return 'bounce';
  }
  const match = matchIncoming(store, mail);
  if (!match) return 'dropped';
  // The person's details were erased: their mail is not kept again.
  if (match.kind === 'campaign' && !match.contact) return 'dropped';
  const at = (mail.date && !Number.isNaN(mail.date.getTime()) ? mail.date : raw.internalDate).toISOString();
  const placed = placeInThread(rt, match, mail, at);
  const thread = getThreadRow(store, placed.threadId);
  if (!thread) return 'dropped';
  const contact = thread.contactId === null ? null : store.getContact(thread.contactId);
  const names = [contact?.name ?? '', mail.fromName ?? ''].filter(Boolean);
  const ourTexts = threadMessages(store, thread.id).filter((m) => m.direction === 'out').map((m) => m.text);
  const cleanText = cleanIncomingText(mail.text, names, ourTexts);
  const auto = autoReplyKind(mail.headers, mail.subject);

  let label: InboxLabel;
  let summary: string;
  let needsReply: boolean;
  let triageBy: 'claude' | 'rules' = 'rules';
  let suggestion = null;
  // The stop words matched but Claude read the reply differently: a person decides (one tap).
  let maybeStop = false;
  if (auto) {
    label = auto;
    summary = ruleSummary(auto);
    needsReply = false;
  } else {
    const result = await triageReply(
      { cleanText, ourEmailText: ourEmailText(store, thread.id, names), facts: siteFacts(store, thread.campaignId), campaignId: thread.campaignId },
      { cfg: rt.cfg, store, llm: rt.llm, budget, now: rt.now() },
    );
    if (result.aiError) claudeFailing(rt, result.aiError);
    else if (result.by === 'claude' && store.getMeta('claude_status') === 'failing') store.setMeta('claude_status', 'ok');
    const ruleStop = isUnsubscribeRequest(cleanText);
    // Without Claude the rule decides. With Claude, both must agree before anyone is stopped for
    // good: "please don't unsubscribe me" matches the words but is no request to stop.
    const claudeRead = result.by === 'claude' && result.aiError === null;
    maybeStop = ruleStop && claudeRead && result.label !== 'unsubscribe_request';
    label = ruleStop && !maybeStop ? 'unsubscribe_request' : result.label;
    summary = maybeStop ? `${MAYBE_STOP} ${result.summary}` : label === result.label ? result.summary : ruleSummary(label);
    needsReply = label === 'unsubscribe_request' ? false : result.needsReply || maybeStop;
    triageBy = result.by;
    suggestion = needsReply ? result.suggestion : null;
  }

  const id = insertMessage(store, {
    threadId: thread.id,
    direction: 'in',
    kind: auto ? 'auto' : 'reply',
    messageId: mail.messageId,
    inReplyTo: mail.inReplyTo,
    refs: mail.references,
    fromEmail: mail.fromEmail ?? thread.contactEmail,
    fromName: mail.fromName,
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    htmlSafe: mail.htmlSafe,
    hasRemoteImages: mail.hasRemoteImages,
    label,
    summary,
    triageBy: auto ? 'rules' : triageBy,
    sentBy: null,
    sentAt: at,
    imapUid: raw.uid,
  });
  if (id === null) return 'known';
  const personWaiting = auto !== null && thread.needsReply && thread.label !== null && thread.label !== 'out_of_office' && thread.label !== 'auto_reply_or_bounce';
  if (personWaiting) updateThread(store, thread.id, { unread: true });
  else updateThread(store, thread.id, { label, summary, needsReply, unread: true, done: false, ...(needsReply ? { suggestion } : {}) });
  // The person who wrote, who may be someone in copy rather than the thread's contact.
  const sender = (mail.fromEmail ?? thread.contactEmail).toLowerCase();
  const senderContact = sender === thread.contactEmail.toLowerCase() ? contact : store.getContactByEmail(sender);
  const who = firstNameOf(senderContact?.name ?? mail.fromName ?? null);
  if (label === 'unsubscribe_request') stopEmails(rt, sender, senderContact?.id ?? null, thread.id, who);
  if (!auto) {
    publishUpdate(store, {
      kind: 'reply.received',
      // "Reply from Meera: interested"; a reply with no clearer label is just "Reply from Meera".
      title: maybeStop
        ? `Reply from ${who ?? 'a contact'}: may be asking to stop emails`
        : label === 'other'
          ? `Reply from ${who ?? 'a contact'}`
          : `Reply from ${who ?? 'a contact'}: ${LABEL_WORDS[label]}`,
      body: summary,
      tone: maybeStop ? 'attention' : label === 'interested' || label === 'wants_call' ? 'good' : label === 'question' ? 'attention' : 'neutral',
      href: `/inbox/${thread.id}`,
      threadId: thread.id,
      contactId: contact?.id ?? null,
      campaignId: thread.campaignId,
      label,
      dedupeKey: mail.messageId ? `reply:${mail.messageId}` : null,
    });
  }
  return placed.created ? 'thread' : 'message';
}

function placeInThread(rt: Runtime, match: MailMatch, mail: ParsedIncoming, at: string): { threadId: number; created: boolean } {
  const { store } = rt;
  if (match.kind === 'thread') {
    if (match.contact) {
      const t = getThreadRow(store, match.threadId);
      if (t && t.contactId === null) updateThread(store, t.id, { contactId: match.contact.id });
    }
    return { threadId: match.threadId, created: false };
  }
  if (match.kind === 'campaign') {
    const r = match.recipient;
    const existing = findCampaignThread(store, r.email, r.campaignId);
    if (existing !== null) return { threadId: existing, created: false };
    const campaign = store.getCampaign(r.campaignId);
    const threadId = createThread(store, { contactId: match.contact?.id ?? null, contactEmail: r.email, campaignId: r.campaignId, subject: campaign?.subject ?? mail.subject, at });
    if (campaign) insertCampaignMessage(rt, threadId, campaign, r);
    return { threadId, created: true };
  }
  const since = new Date(rt.now().getTime() - OPEN_THREAD_DAYS * DAY_MS).toISOString();
  const open = newestOpenThread(store, match.contact.email, since);
  if (open !== null) return { threadId: open, created: false };
  const threadId = createThread(store, { contactId: match.contact.id, contactEmail: match.contact.email, campaignId: null, subject: mail.subject || '(no subject)', at });
  return { threadId, created: true };
}

/** Our weekly email as the first message of the thread, so the conversation reads in order. */
function insertCampaignMessage(rt: Runtime, threadId: number, campaign: Campaign, r: Recipient): void {
  const first = firstNameOf(r.firstName);
  const text = [first ? `Hi ${first},` : 'Hello,', ...campaign.paragraphs, `${campaign.linkText}: ${campaign.linkUrl}`].join('\n\n');
  const from = rt.cfg.mail.from;
  insertMessage(rt.store, {
    threadId,
    direction: 'out',
    kind: 'campaign',
    messageId: r.messageId,
    inReplyTo: null,
    refs: [],
    fromEmail: (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).toLowerCase(),
    fromName: rt.cfg.platform.name,
    to: [r.email],
    subject: campaign.subject,
    text,
    htmlSafe: null,
    hasRemoteImages: false,
    label: null,
    summary: null,
    triageBy: null,
    sentBy: null,
    sentAt: r.sentAt ?? campaign.sentAt ?? campaign.updatedAt,
  });
}

/** Our newest email in the thread, with the contact's name taken out (it starts "Hi Meera,"). */
export function ourEmailText(store: Store, threadId: number, names: readonly string[]): string | null {
  const ours = threadMessages(store, threadId).filter((m) => m.direction === 'out');
  const text = ours[ours.length - 1]?.text;
  return text ? cleanIncomingText(text, names) : null;
}

/** The thread's weekly email facts, then the 3 newest other weekly emails' facts; at most 30. */
export function siteFacts(store: Store, campaignId: number | null): SiteFact[] {
  const campaigns: Campaign[] = [];
  const own = campaignId === null ? null : store.getCampaign(campaignId);
  if (own) campaigns.push(own);
  for (const c of store.listCampaigns({ status: ['sent', 'sending', 'paused', 'approved', 'pending_approval'], limit: 6 })) {
    if (campaigns.length >= 4) break;
    if (!campaigns.some((x) => x.id === c.id)) campaigns.push(c);
  }
  const facts: SiteFact[] = [];
  for (const c of campaigns) {
    for (const f of c.facts) facts.push({ id: `c${c.id}-${f.id}`, fact: f.fact, quote: f.quote, url: c.linkUrl });
  }
  return facts.slice(0, 30);
}

/** §8: at once, never undone automatically. Applies to the sender, never to others in the thread. */
function stopEmails(rt: Runtime, email: string, contactId: number | null, threadId: number, who: string | null): void {
  const { store } = rt;
  store.tx(() => {
    if (contactId !== null) store.withdrawConsent(contactId, 'reply');
    store.suppress({ email }, 'remove_me_reply', 'Asked by reply', 'inbox');
    store.audit('inbox', 'inbox.unsubscribe_request', null, { threadId, contactId });
  });
  publishUpdate(store, {
    kind: 'contact.do_not_email',
    title: `${who ?? 'A contact'} asked to stop emails. Added to Do not email.`,
    tone: 'attention',
    href: `/inbox/${threadId}`,
    threadId,
    contactId,
    dedupeKey: `remove_me:${threadId}`,
  });
}

function claudeFailing(rt: Runtime, error: string): void {
  const day = localDay(rt.now(), rt.cfg.schedule.timezone);
  log.warn('inbox triage fell back to rules', { error: error.replace(/[^\w .:-]/g, '').slice(0, 120) });
  // Home's health card and Settings, Claude show this, not only the "Check the key" button.
  rt.store.setMeta('claude_status', 'failing');
  rt.store.setMeta('claude_last_error', 'Claude could not read a reply just now. Check the key and the credit in the Claude Console.');
  publishUpdate(rt.store, {
    kind: 'claude.failing',
    title: 'Claude could not read a reply. A simple answer was suggested instead.',
    tone: 'problem',
    href: '/settings/claude',
    dedupeKey: `claude.failing:${day}`,
  });
}

function recordSuccess(rt: Runtime): void {
  const { store } = rt;
  const failures = Number(store.getMeta('imap_failures') ?? '0');
  store.setMeta('imap_last_ok_at', rt.now().toISOString());
  store.setMeta('imap_failures', '0');
  store.deleteMeta(AUTH_FAILURES);
  store.deleteMeta('imap_last_error');
  if (failures >= FAILING_AFTER) {
    publishUpdate(store, {
      kind: 'inbox.recovered',
      title: 'The inbox connection works again',
      tone: 'good',
      href: '/inbox',
      dedupeKey: `inbox.recovered:${rt.now().toISOString()}`,
    });
  }
}

function recordFailure(rt: Runtime, err: unknown): void {
  const { store } = rt;
  const failures = Number(store.getMeta('imap_failures') ?? '0') + 1;
  store.setMeta('imap_failures', String(failures));
  const message = err instanceof Error && err.name === 'MailboxError' ? err.message : 'The inbox could not be read just now.';
  store.setMeta('imap_last_error', message);
  // A refused password is counted apart: the 2-minute job then backs off (see authBackoffMinutes).
  if (err instanceof MailboxError && err.auth) store.setMeta(AUTH_FAILURES, String(Number(store.getMeta(AUTH_FAILURES) ?? '0') + 1));
  else store.deleteMeta(AUTH_FAILURES);
  log.warn('inbox fetch failed', { failures });
  if (failures >= FAILING_AFTER) {
    publishUpdate(store, {
      kind: 'inbox.failing',
      title: `The inbox cannot be read: ${message}`,
      tone: 'problem',
      href: '/settings/email',
      dedupeKey: `inbox.failing:${localDay(rt.now(), rt.cfg.schedule.timezone)}`,
    });
  }
}
