/**
 * The real mailbox over IMAP (imapflow). Read-only: the folder is opened with readOnly, so the
 * owner's mail app still shows every message as it was. Only appendSent writes (a copy of a reply).
 */
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { ImapFlow } from 'imapflow';
import type { ImapSettings } from '../config.js';
import { isPrivateAddress } from '../site/safe-fetch.js';
import { MAX_RAW_BYTES, MailboxError, type Mailbox, type RawMail } from './mailbox.js';

/** The options type is not exported by the package entry, so it is read off the constructor. */
type ImapFlowOptions = NonNullable<ConstructorParameters<typeof ImapFlow>[0]>;

export interface ImapMailboxOptions {
  /** Tests and local mail servers only: allow hosts on this computer or a private network. */
  allowPrivate: boolean;
}

export class ImapMailbox implements Mailbox {
  private client: ImapFlow | null = null;
  private validity = '';

  constructor(
    private readonly settings: ImapSettings,
    private readonly opts: ImapMailboxOptions,
  ) {}

  async connect(): Promise<void> {
    await assertPublicHost(this.settings.host, this.opts.allowPrivate);
    const client = new ImapFlow(imapOptions(this.settings));
    // An idle connection that drops emits 'error'; without a listener that would end the process.
    client.on('error', () => undefined);
    try {
      await client.connect();
      const box = await client.mailboxOpen(this.settings.folder || 'INBOX', { readOnly: true });
      this.validity = box.uidValidity.toString();
      this.client = client;
    } catch (err) {
      await client.logout().catch(() => undefined);
      throw toMailboxError(err);
    }
  }

  uidValidity(): string {
    return this.validity;
  }

  async fetchSince(uid: number, max: number): Promise<RawMail[]> {
    const client = this.need();
    const out: RawMail[] = [];
    try {
      // Sizes first, so a huge message is skipped without downloading it. "n:*" always returns
      // the newest message, even when its UID is below n, hence the filter.
      const small: number[] = [];
      for await (const msg of client.fetch(`${uid + 1}:*`, { uid: true, size: true }, { uid: true })) {
        if (msg.uid > uid && (msg.size ?? 0) <= MAX_RAW_BYTES) small.push(msg.uid);
      }
      const wanted = small.sort((a, b) => a - b).slice(0, max);
      if (wanted.length === 0) return [];
      for await (const msg of client.fetch(wanted.join(','), { uid: true, source: true, internalDate: true }, { uid: true })) {
        if (msg.source && msg.source.length <= MAX_RAW_BYTES) out.push({ uid: msg.uid, source: msg.source, internalDate: toDate(msg.internalDate) });
      }
    } catch (err) {
      throw toMailboxError(err);
    }
    return out.sort((a, b) => a.uid - b.uid);
  }

  async searchSince(date: Date): Promise<number[]> {
    const client = this.need();
    try {
      const uids = await client.search({ since: date }, { uid: true });
      return (uids || []).sort((a, b) => a - b);
    } catch (err) {
      throw toMailboxError(err);
    }
  }

  async appendSent(raw: Buffer): Promise<boolean> {
    const client = this.need();
    try {
      const folders = await client.list();
      const sent = folders.find((f) => f.specialUse === '\\Sent');
      if (!sent) return false;
      const result = await client.append(sent.path, raw, ['\\Seen']);
      return result !== false;
    } catch {
      return false;
    }
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = null;
    if (client) await client.logout().catch(() => undefined);
  }

  private need(): ImapFlow {
    if (!this.client) throw new MailboxError('The mailbox is not connected.');
    return this.client;
  }
}

/**
 * The connection options. Without `secure` the connection must upgrade with STARTTLS: left to
 * imapflow's default, an attacker on the path could strip the server's offer and the password
 * would cross the wire in clear.
 */
export function imapOptions(settings: ImapSettings): ImapFlowOptions {
  return {
    host: settings.host,
    port: settings.port,
    secure: settings.secure,
    ...(settings.secure ? {} : { doSTARTTLS: true }),
    auth: { user: settings.user, pass: settings.pass },
    // imapflow logs every command, which would include addresses and subjects.
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 20_000,
    greetingTimeout: 20_000,
    socketTimeout: 60_000,
  };
}

/** Settings could point at an internal address; refuse those unless explicitly allowed. */
export async function assertPublicHost(host: string, allowPrivate: boolean): Promise<void> {
  if (allowPrivate) return;
  const name = host.trim().toLowerCase();
  if (!name || name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.internal')) {
    throw new MailboxError('That mail server address is not allowed. Please use your provider’s public server name.');
  }
  let addresses: string[];
  try {
    addresses = isIP(name) ? [name] : (await lookup(name, { all: true })).map((a) => a.address);
  } catch {
    throw new MailboxError('The mail server name could not be found. Please check it for typing mistakes.');
  }
  if (addresses.length === 0 || addresses.some((a) => isPrivateAddress(a))) {
    throw new MailboxError('That mail server address is not allowed. Please use your provider’s public server name.');
  }
}

function toDate(value: Date | string | undefined): Date {
  if (value instanceof Date) return value;
  const parsed = value ? new Date(value) : new Date();
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

/** Plain words for the owner. Never the server's own text: it can echo the user name. */
function toMailboxError(err: unknown): MailboxError {
  if (err instanceof MailboxError) return err;
  const fields = typeof err === 'object' && err !== null ? (err as Record<string, unknown>) : {};
  const code = typeof fields.code === 'string' ? fields.code : '';
  const authFailed = fields.authenticationFailed === true || /AUTHENTICATIONFAILED|auth/i.test(String(fields.serverResponseCode ?? ''));
  if (authFailed) return new MailboxError('The mail password was refused. Check the user name and the app password.', true);
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return new MailboxError('The mail server name could not be found.');
  if (code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'ECONNRESET' || code === 'ETIMEOUT') {
    return new MailboxError('The mail server did not answer. Check the server name and port.');
  }
  if (/mailbox|folder|NONEXISTENT/i.test(String(fields.responseText ?? ''))) {
    return new MailboxError('The inbox folder was not found. Check the folder name (usually INBOX).');
  }
  return new MailboxError('The inbox could not be read just now. We will try again in a few minutes.');
}
