/**
 * The inbox service: threads, suggested answers and sending replies.
 * owner: inbox. These are stubs with fixed signatures; each throws until the inbox is built.
 */
import type {
  InboxCheckResult,
  InboxPage,
  InboxQuery,
  MailboxStatus,
  TestInboxRequest,
  TestResult,
  ThreadDetail,
} from '../api/contract.js';
import type { AuthUser } from '../auth/types.js';
import type { Runtime } from '../runtime.js';

export class InboxError extends Error {
  constructor(
    readonly code: 'not_found' | 'do_not_email' | 'empty' | 'rate_limited' | 'mail_failed' | 'off',
    message: string,
  ) {
    super(message);
    this.name = 'InboxError';
  }
}

const notReady = (): never => {
  throw new Error('not ready');
};

export function listThreads(_rt: Runtime, _q: InboxQuery): InboxPage {
  return notReady();
}

export function getThread(_rt: Runtime, _id: number, _opts: { markRead: boolean }): ThreadDetail | null {
  return notReady();
}

export function saveReplyDraft(_rt: Runtime, _threadId: number, _text: string, _actor: string): ThreadDetail {
  return notReady();
}

export async function suggestReply(_rt: Runtime, _threadId: number, _actor: string): Promise<ThreadDetail> {
  return notReady();
}

export async function sendReply(
  _rt: Runtime,
  _threadId: number,
  _text: string,
  _by: { user: AuthUser; via: 'app' | 'claude' },
): Promise<ThreadDetail> {
  return notReady();
}

export function setThreadDone(_rt: Runtime, _threadId: number, _done: boolean, _actor: string): ThreadDetail {
  return notReady();
}

export function threadDoNotEmail(_rt: Runtime, _threadId: number, _note: string | null, _actor: string): ThreadDetail {
  return notReady();
}

export async function checkMailboxNow(_rt: Runtime): Promise<InboxCheckResult> {
  return notReady();
}

export function mailboxStatus(_rt: Runtime): MailboxStatus {
  return notReady();
}

export async function testMailbox(_rt: Runtime, _imap?: TestInboxRequest['imap']): Promise<TestResult> {
  return notReady();
}
