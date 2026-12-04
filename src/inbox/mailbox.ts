/**
 * The mailbox replies arrive in, behind a small interface so the fetch logic can be tested with an
 * in-memory fake. The real one (imap-mailbox.ts) only reads: it never marks mail read or moves it.
 */

/** One message as the server holds it. */
export interface RawMail {
  uid: number;
  /** The whole message, at most MAX_RAW_BYTES. */
  source: Buffer;
  internalDate: Date;
}

export interface Mailbox {
  connect(): Promise<void>;
  /** Changes when the server renumbers the folder; the saved position is then useless. */
  uidValidity(): string;
  /** Messages with a UID above `uid`, oldest first, at most `max`. */
  fetchSince(uid: number, max: number): Promise<RawMail[]>;
  /** UIDs of messages that arrived on or after `date`, oldest first. */
  searchSince(date: Date): Promise<number[]>;
  /** Saves a copy of a sent reply in the Sent folder. False when there is no such folder. */
  appendSent(raw: Buffer): Promise<boolean>;
  close(): Promise<void>;
}

/** Larger messages are skipped: replies are short, and big ones are attachments we never show. */
export const MAX_RAW_BYTES = 2 * 1024 * 1024;

export class MailboxError extends Error {
  constructor(
    message: string,
    /** The sign-in was refused (wrong password, app password needed). */
    readonly auth: boolean = false,
  ) {
    super(message);
    this.name = 'MailboxError';
  }
}
