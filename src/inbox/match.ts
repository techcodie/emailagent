/**
 * Decides whether an incoming email belongs to this work (§8): a reply to an email we sent, mail
 * from a known contact, or a delivery report about either. Anything else is dropped unstored.
 */
import type { Store } from '../db/store.js';
import type { Contact, Recipient } from '../types.js';
import { threadIdByMessageId } from './threads.js';

export type MailMatch =
  /** Answers one of our weekly emails. */
  | { kind: 'campaign'; recipient: Recipient; contact: Contact | null }
  /** Answers a message already in a thread (one of our replies, or theirs). */
  | { kind: 'thread'; threadId: number; contact: Contact | null }
  /** From a known contact, without a reference we recognise. */
  | { kind: 'contact'; contact: Contact };

export function matchIncoming(store: Store, mail: { refs: readonly string[]; fromEmail: string | null }): MailMatch | null {
  const from = mail.fromEmail ? store.getContactByEmail(mail.fromEmail) : null;
  for (const ref of mail.refs) {
    const recipient = store.findRecipientByMessageId(ref);
    if (recipient) return { kind: 'campaign', recipient, contact: store.getContact(recipient.contactId) ?? from };
    const threadId = threadIdByMessageId(store, ref);
    if (threadId !== null) return { kind: 'thread', threadId, contact: from };
  }
  return from ? { kind: 'contact', contact: from } : null;
}
