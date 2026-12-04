/** A mailbox in memory, for tests and the demo: add raw messages, then fetch them like IMAP. */
import { MAX_RAW_BYTES, MailboxError, type Mailbox, type RawMail } from './mailbox.js';

export class MemoryMailbox implements Mailbox {
  private messages: RawMail[] = [];
  private nextUid = 1;
  private validity = '1';
  /** Copies saved with appendSent. */
  readonly sent: Buffer[] = [];
  /** When set, connect() fails with this error (to test the failure counter). */
  failWith: MailboxError | null = null;
  /** False imitates a server without a Sent folder. */
  hasSentFolder = true;
  connects = 0;
  closed = 0;

  /** Adds a message as if it had just arrived. Returns its UID. */
  deliver(source: string | Buffer, internalDate: Date = new Date()): number {
    const uid = this.nextUid++;
    this.messages.push({ uid, source: Buffer.isBuffer(source) ? source : Buffer.from(source), internalDate });
    return uid;
  }

  /** Imitates the server renumbering the folder: new validity, new UIDs. */
  renumber(): void {
    this.validity = String(Number(this.validity) + 1);
    this.nextUid = 1;
    this.messages = this.messages.map((m) => ({ ...m, uid: this.nextUid++ }));
  }

  async connect(): Promise<void> {
    this.connects += 1;
    if (this.failWith) throw this.failWith;
  }

  uidValidity(): string {
    return this.validity;
  }

  async fetchSince(uid: number, max: number): Promise<RawMail[]> {
    return this.messages.filter((m) => m.uid > uid && m.source.length <= MAX_RAW_BYTES).slice(0, max);
  }

  async searchSince(date: Date): Promise<number[]> {
    return this.messages.filter((m) => m.internalDate.getTime() >= date.getTime()).map((m) => m.uid);
  }

  async appendSent(raw: Buffer): Promise<boolean> {
    if (!this.hasSentFolder) return false;
    this.sent.push(raw);
    return true;
  }

  async close(): Promise<void> {
    this.closed += 1;
  }
}
