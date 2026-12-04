import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTransport as createMailer, type SendMailOptions, type Transporter } from 'nodemailer';
import type { Config } from '../config.js';
import { TransportError, type OutgoingMessage, type SendResult, type Transport } from '../types.js';

/**
 * Error codes for problems with our own mail setup, not with one recipient: signing in, reaching
 * the server, TLS. Every message would fail the same way, so they never count against a recipient.
 */
const SETUP_CODES = new Set([
  'EAUTH',
  'ENOAUTH',
  'EOAUTH2',
  'ECONNECTION',
  'ETIMEDOUT',
  'ESOCKET',
  'EDNS',
  'ETLS',
  'EPROTOCOL',
  'EPROXY',
  'EREQUIRETLS',
  'ECONNRESET',
  'ECONNREFUSED',
  'EPIPE',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);
/**
 * SMTP stages (nodemailer's `command`) whose refusal concerns one recipient or one message. A
 * refusal at any other stage (greeting, EHLO, STARTTLS, AUTH, MAIL FROM) is a setup problem.
 */
const MESSAGE_COMMANDS = new Set(['RCPT TO', 'DATA', 'API']);
/** Codes that mean this message can never be sent as it is (for example an invalid address). */
const PERMANENT_CODES = new Set(['EENVELOPE']);
const ADDRESS_RE = /[^\s<>()[\]",;:@]+@[^\s<>()[\]",;:@]+/g;

/**
 * The transport chosen in the configuration: real SMTP (pooled, at most two connections)
 * or `.eml` files in the outbox folder for trying things out.
 */
export function createTransport(cfg: Config): Transport {
  if (cfg.mail.transport === 'smtp') {
    if (!cfg.mail.smtpUrl) throw new Error('SMTP_URL is required when MAIL_TRANSPORT=smtp');
    return new SmtpTransport(cfg.mail.smtpUrl, cfg.mail.requireTls);
  }
  return new FileTransport(cfg.mail.outboxDir);
}

/** Keeps messages in memory. For tests; `failWith` makes every send fail until it is cleared. */
export class MemoryTransport implements Transport {
  readonly name = 'memory' as const;
  readonly sent: OutgoingMessage[] = [];
  private failure: TransportError | null = null;
  private counter = 0;

  failWith(err: TransportError | null): void {
    this.failure = err;
  }

  async send(message: OutgoingMessage): Promise<SendResult> {
    if (this.failure) throw this.failure;
    this.sent.push({ ...message, headers: { ...message.headers } });
    this.counter += 1;
    const given = headerValue(message.headers, 'Message-ID');
    return { messageId: given ? bareMessageId(given) : `${this.counter}.${randomBytes(6).toString('hex')}@memory.invalid` };
  }
}

/**
 * Turns anything a transport throws into a TransportError. Sign-in, connection and sender
 * problems are setup errors (see SETUP_CODES and MESSAGE_COMMANDS), whatever their reply code:
 * "535 authentication failed" says nothing about the recipient. Otherwise SMTP replies decide by
 * their class (5xx permanent, 4xx temporary; 503 "bad sequence" is temporary, as nodemailer
 * treats it). Addresses are removed from the message, so it can be logged and stored safely.
 */
export function toTransportError(err: unknown): TransportError {
  if (err instanceof TransportError) return err;
  const fields: Record<string, unknown> = typeof err === 'object' && err !== null ? (err as Record<string, unknown>) : {};
  const raw = typeof fields.message === 'string' && fields.message ? fields.message : String(err);
  const message = raw.replace(ADDRESS_RE, '[address]').replace(/\s+/g, ' ').trim().slice(0, 300);
  const code = typeof fields.code === 'string' ? fields.code : null;
  const command = typeof fields.command === 'string' ? fields.command.trim().toUpperCase() : null;
  const responseCode =
    typeof fields.responseCode === 'number' && Number.isInteger(fields.responseCode) ? fields.responseCode : null;
  if ((code !== null && SETUP_CODES.has(code)) || (command !== null && !MESSAGE_COMMANDS.has(command))) {
    return new TransportError(message, false, responseCode, true);
  }
  if (responseCode !== null && responseCode >= 400 && responseCode < 600) {
    return new TransportError(message, responseCode >= 500 && responseCode !== 503, responseCode);
  }
  if (code !== null && PERMANENT_CODES.has(code)) return new TransportError(message, true, responseCode);
  return new TransportError(message, false, responseCode);
}

/**
 * True for a permanent failure that means the mailbox does not exist ("550 5.1.1 user unknown").
 * An enhanced status code decides when there is one (5.1.x = addressing); otherwise 550, 551 and 553 count.
 */
export function isUnknownUser(err: TransportError): boolean {
  if (!err.permanent) return false;
  const enhanced = /\b5\.(\d{1,3})\.\d{1,3}\b/.exec(err.message);
  if (enhanced) return enhanced[1] === '1';
  return err.responseCode === 550 || err.responseCode === 551 || err.responseCode === 553;
}

/** Message ids are stored without angle brackets. */
export function bareMessageId(value: string): string {
  return value.trim().replace(/^<+|>+$/g, '');
}

class SmtpTransport implements Transport {
  readonly name = 'smtp';
  private readonly mailer: Transporter;

  constructor(smtpUrl: string, requireTls: boolean) {
    // The URL holds the password: it is passed to nodemailer and never logged.
    // Timeouts are well under the worker's 2-minute send lease, so a stuck server cannot
    // hold a send open long enough for a second worker to take over (nodemailer waits 10 minutes by default).
    this.mailer = createMailer({
      url: smtpUrl,
      pool: true,
      maxConnections: 2,
      connectionTimeout: 30_000,
      greetingTimeout: 30_000,
      socketTimeout: 60_000,
      // smtp:// must upgrade with STARTTLS: a password is never sent in the clear.
      requireTLS: requireTls,
    });
  }

  async send(message: OutgoingMessage): Promise<SendResult> {
    try {
      const options = mailOptions(message);
      const info = await this.mailer.sendMail(options);
      return { messageId: bareMessageId(String(info.messageId ?? options.messageId ?? '')) };
    } catch (err) {
      throw toTransportError(err);
    }
  }

  async close(): Promise<void> {
    this.mailer.close();
  }
}

class FileTransport implements Transport {
  readonly name = 'file';
  private readonly mailer = createMailer({ streamTransport: true, buffer: true, newline: 'unix' });

  constructor(private readonly outboxDir: string) {}

  async send(message: OutgoingMessage): Promise<SendResult> {
    try {
      const info = await this.mailer.sendMail(mailOptions(message));
      if (!Buffer.isBuffer(info.message)) throw new Error('the message was not built as a buffer');
      // Each file holds an address and a whole email, so only this user may read them.
      await mkdir(this.outboxDir, { recursive: true, mode: 0o700 });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const file = join(this.outboxDir, `${stamp}-${randomBytes(4).toString('hex')}.eml`);
      await writeFile(file, info.message, { flag: 'wx', mode: 0o600 });
      return { messageId: bareMessageId(info.messageId) };
    } catch (err) {
      throw toTransportError(err);
    }
  }
}

/**
 * Every email carries a Message-ID we chose: the one in `headers` when the caller set it (an inbox
 * reply), else `<uuid@mail-from-domain>`. It is stored, so replies can be matched to what we sent.
 */
export function messageIdFor(message: OutgoingMessage): string {
  const given = headerValue(message.headers, 'Message-ID');
  if (given) return `<${bareMessageId(given)}>`;
  const address = /<([^<>]+)>\s*$/.exec(message.from)?.[1] ?? message.from;
  const domain = address.slice(address.lastIndexOf('@') + 1).trim().toLowerCase();
  return `<${randomUUID()}@${/^[a-z0-9.-]+$/.test(domain) && domain.includes('.') ? domain : 'localhost'}>`;
}

function headerValue(headers: Record<string, string>, name: string): string | null {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) if (key.toLowerCase() === wanted && value.trim()) return value.trim();
  return null;
}

function mailOptions(message: OutgoingMessage): SendMailOptions {
  const options: SendMailOptions = {
    from: message.from,
    to: message.to,
    messageId: messageIdFor(message),
    subject: message.subject.replace(/[\r\n]+/g, ' ').trim(),
    text: message.text,
    headers: cleanHeaders(message.headers),
    // Our messages never attach files or remote content.
    disableFileAccess: true,
    disableUrlAccess: true,
  };
  if (message.html) options.html = message.html;
  if (message.replyTo) options.replyTo = message.replyTo;
  return options;
}

function cleanHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!/^[A-Za-z0-9-]+$/.test(key)) continue;
    // Set through `messageId`, so nodemailer writes it once.
    if (key.toLowerCase() === 'message-id') continue;
    out[key] = value.replace(/[\r\n]+/g, ' ').trim();
  }
  return out;
}
