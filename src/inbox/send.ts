/**
 * Sends a person's answer inside an existing thread: only to that thread's contact, never to Do not
 * email, with In-Reply-To and References so it threads in their mail app. A copy goes to the Sent
 * folder over IMAP when the provider does not save sent mail itself.
 */
import { randomUUID } from 'node:crypto';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import type { Config } from '../config.js';
import type { Store } from '../db/store.js';
import { escapeHtml, firstNameOf } from '../email/render.js';
import type { OutgoingMessage, Transport } from '../types.js';
import type { Mailbox } from './mailbox.js';
import { insertMessage, threadMessages, updateThread, type ThreadRow } from './threads.js';

export const REFERENCES_MAX = 20;

export interface ReplyParts {
  greeting: string;
  signOff: string;
}

/** "Hi Meera," and "Best wishes,\nAnil\nExample Platform": the parts code adds around the answer. */
export function replyParts(store: Store, cfg: Config, thread: ThreadRow, userName: string): ReplyParts {
  const contact = thread.contactId === null ? null : store.getContact(thread.contactId);
  const first = firstNameOf(contact?.name ?? null);
  const signer = firstNameOf(userName) ?? userName.trim().split(/\s+/)[0] ?? '';
  return {
    greeting: first ? `Hi ${first},` : 'Hello,',
    signOff: ['Best wishes,', signer, cfg.platform.name].filter(Boolean).join('\n'),
  };
}

export function replySubject(subject: string): string {
  const clean = subject.replace(/[\r\n]+/g, ' ').trim();
  return /^(re|aw|sv)\s*:/i.test(clean) ? clean : `Re: ${clean || 'your email'}`;
}

/** In-Reply-To: the newest incoming message; References: the chain, oldest first, at most 20. */
export function threadingHeaders(store: Store, threadId: number): { inReplyTo: string | null; references: string[] } {
  const messages = threadMessages(store, threadId);
  const incoming = messages.filter((m) => m.direction === 'in' && m.messageId);
  const newestIn = incoming[incoming.length - 1] ?? null;
  const chain: string[] = [];
  for (const m of messages) {
    for (const ref of m.refs) if (!chain.includes(ref)) chain.push(ref);
    if (m.messageId && !chain.includes(m.messageId)) chain.push(m.messageId);
  }
  return { inReplyTo: newestIn?.messageId ?? null, references: chain.slice(-REFERENCES_MAX) };
}

function mailDomain(from: string): string {
  const address = /<([^<>]+)>\s*$/.exec(from)?.[1] ?? from;
  const domain = address.slice(address.lastIndexOf('@') + 1).trim().toLowerCase();
  return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain) ? domain : 'localhost';
}

export interface BuiltReply {
  message: OutgoingMessage;
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  body: string;
}

export function buildReply(
  store: Store,
  cfg: Config,
  thread: ThreadRow,
  text: string,
  opts: { userName: string; replyTo: string | null },
): BuiltReply {
  const parts = replyParts(store, cfg, thread, opts.userName);
  const body = `${parts.greeting}\n\n${text.trim()}\n\n${parts.signOff}`;
  const html = body
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
  const messageId = `${randomUUID()}@${mailDomain(cfg.mail.from)}`;
  const { inReplyTo, references } = threadingHeaders(store, thread.id);
  const headers: Record<string, string> = { 'Message-ID': `<${messageId}>` };
  if (inReplyTo) headers['In-Reply-To'] = `<${inReplyTo}>`;
  if (references.length > 0) headers.References = references.map((r) => `<${r}>`).join(' ');
  return {
    message: { from: cfg.mail.from, to: thread.contactEmail, replyTo: opts.replyTo, subject: replySubject(thread.subject), html: `<!doctype html><html><body>${html}</body></html>`, text: body, headers },
    messageId,
    inReplyTo,
    references,
    body,
  };
}

/** The same message as raw bytes, for the Sent folder. */
export async function composeRaw(built: BuiltReply, date: Date): Promise<Buffer> {
  const m = built.message;
  const composer = new MailComposer({
    from: m.from,
    to: m.to,
    replyTo: m.replyTo ?? undefined,
    subject: m.subject,
    text: m.text,
    html: m.html,
    messageId: `<${built.messageId}>`,
    inReplyTo: built.inReplyTo ? `<${built.inReplyTo}>` : undefined,
    references: built.references.map((r) => `<${r}>`),
    date,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return composer.compile().build();
}

/** Sends, stores the outgoing message and clears "needs reply". The caller checks rights and limits. */
export async function deliverReply(
  deps: { store: Store; cfg: Config; transport: Transport; now: Date },
  thread: ThreadRow,
  built: BuiltReply,
  sentBy: string,
): Promise<number | null> {
  await deps.transport.send(built.message);
  const at = deps.now.toISOString();
  const id = insertMessage(deps.store, {
    threadId: thread.id,
    direction: 'out',
    kind: 'reply',
    messageId: built.messageId,
    inReplyTo: built.inReplyTo,
    refs: built.references,
    fromEmail: addressOf(built.message.from),
    fromName: nameOf(built.message.from),
    to: [thread.contactEmail],
    subject: built.message.subject,
    text: built.body,
    htmlSafe: null,
    hasRemoteImages: false,
    label: null,
    summary: null,
    triageBy: null,
    sentBy,
    sentAt: at,
  });
  updateThread(deps.store, thread.id, { needsReply: false, suggestion: null, unread: false });
  return id;
}

/** Best effort: a missing Sent folder or a failed upload never undoes a sent reply. */
export async function saveToSent(mailbox: Mailbox, raw: Buffer): Promise<boolean> {
  try {
    await mailbox.connect();
    return await mailbox.appendSent(raw);
  } catch {
    return false;
  } finally {
    await mailbox.close().catch(() => undefined);
  }
}

function addressOf(from: string): string {
  return (/<([^<>]+)>\s*$/.exec(from)?.[1] ?? from).trim().toLowerCase();
}

function nameOf(from: string): string | null {
  const name = from.replace(/<[^<>]*>\s*$/, '').replace(/^"|"$/g, '').trim();
  return name && !name.includes('@') ? name : null;
}
