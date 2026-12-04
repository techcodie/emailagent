import { mkdtempSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MemoryTransport, createTransport, isUnknownUser, toTransportError } from '../src/send/transport.js';
import { TransportError, type OutgoingMessage } from '../src/types.js';
import { testConfig } from './helpers/config.js';

function message(overrides: Partial<OutgoingMessage> = {}): OutgoingMessage {
  return {
    from: 'Example Platform <hello@mail.example.com>',
    to: 'priya@example.com',
    replyTo: 'team@example.com',
    subject: 'Find any fabric in seconds',
    html: '<p>Hello</p>',
    text: 'Hello\n',
    headers: {
      'List-Unsubscribe': '<https://agent.example.com/u/token-abc>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      'Feedback-ID': '12:fashion:feature:example-platform',
    },
    ...overrides,
  };
}

describe('MemoryTransport', () => {
  it('keeps messages and returns ids without angle brackets', async () => {
    const t = new MemoryTransport();
    const a = await t.send(message());
    const b = await t.send(message({ to: 'rahul@example.com' }));
    expect(t.name).toBe('memory');
    expect(t.sent.map((m) => m.to)).toEqual(['priya@example.com', 'rahul@example.com']);
    expect(a.messageId).not.toMatch(/[<>]/);
    expect(a.messageId).not.toBe(b.messageId);
  });

  it('fails on demand until cleared', async () => {
    const t = new MemoryTransport();
    const failure = new TransportError('421 try again later', false, 421);
    t.failWith(failure);
    await expect(t.send(message())).rejects.toBe(failure);
    t.failWith(null);
    await expect(t.send(message())).resolves.toHaveProperty('messageId');
    expect(t.sent).toHaveLength(1);
  });
});

describe('file transport', () => {
  it('writes an .eml file, creating the outbox folder', async () => {
    const outbox = join(mkdtempSync(join(tmpdir(), 'emailagent-outbox-')), 'nested', 'outbox');
    const transport = createTransport(testConfig({ OUTBOX_DIR: outbox }));
    expect(transport.name).toBe('file');
    const { messageId } = await transport.send(message({ subject: 'Line one\r\nBcc: someone@example.com' }));
    expect(messageId).not.toMatch(/[<>]/);
    const files = readdirSync(outbox);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/^\d{4}-\d{2}-\d{2}T[\d-]+Z-[0-9a-f]{8}\.eml$/);
    const eml = readFileSync(join(outbox, files[0] ?? ''), 'utf8');
    expect(eml).toContain(`Message-ID: <${messageId}>`);
    expect(eml).toContain('Subject: Line one Bcc: someone@example.com');
    expect(eml).not.toMatch(/^Bcc:/m);
    expect(eml).toMatch(/List-Unsubscribe:\s+<https:\/\/agent\.example\.com\/u\/token-abc>/);
    expect(eml).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');
    expect(eml).toContain('Reply-To: team@example.com');
    expect(eml).toContain('multipart/alternative');
  });

  it('keeps the outbox folder and its emails private to this user', async () => {
    const outbox = join(mkdtempSync(join(tmpdir(), 'emailagent-outbox-')), 'outbox');
    const previous = process.umask(0o022); // the usual default, which would leave both readable by others
    try {
      await createTransport(testConfig({ OUTBOX_DIR: outbox })).send(message());
    } finally {
      process.umask(previous);
    }
    expect(statSync(outbox).mode & 0o777).toBe(0o700);
    expect(statSync(join(outbox, readdirSync(outbox)[0] ?? '')).mode & 0o777).toBe(0o600);
  });

  it('sends a text-only message when there is no HTML', async () => {
    const outbox = mkdtempSync(join(tmpdir(), 'emailagent-outbox-'));
    const transport = createTransport(testConfig({ OUTBOX_DIR: outbox }));
    await transport.send(message({ html: '', headers: {} }));
    const eml = readFileSync(join(outbox, readdirSync(outbox)[0] ?? ''), 'utf8');
    expect(eml).toContain('Content-Type: text/plain');
    expect(eml).not.toContain('text/html');
  });
});

describe('toTransportError', () => {
  it('sorts failures into permanent and temporary', () => {
    const smtp = (responseCode: number): Error => Object.assign(new Error(`${responseCode} reply`), { responseCode });
    expect(toTransportError(smtp(550))).toMatchObject({ permanent: true, responseCode: 550 });
    expect(toTransportError(smtp(554))).toMatchObject({ permanent: true, responseCode: 554 });
    expect(toTransportError(smtp(451))).toMatchObject({ permanent: false, responseCode: 451 });
    expect(toTransportError(smtp(421))).toMatchObject({ permanent: false });
    expect(toTransportError(smtp(503))).toMatchObject({ permanent: false });
    for (const code of ['ECONNECTION', 'ETIMEDOUT', 'EDNS', 'ESOCKET', 'ECONNREFUSED', 'EAUTH', 'ETLS']) {
      expect(toTransportError(Object.assign(new Error('x'), { code }))).toEqual(new TransportError('x', false, null, true));
    }
    expect(toTransportError(Object.assign(new Error('bad address'), { code: 'EENVELOPE' }))).toMatchObject({ permanent: true, setup: false });
    expect(toTransportError('something odd')).toMatchObject({ permanent: false, setup: false });
    const original = new TransportError('kept', true, 550);
    expect(toTransportError(original)).toBe(original);
  });

  it('treats sign-in, connection and sender refusals as setup errors, never as the recipient\'s failure', () => {
    const smtpError = (message: string, fields: Record<string, unknown>): Error => Object.assign(new Error(message), fields);
    const signIn = toTransportError(smtpError('Invalid login: 535 5.7.8 Authentication credentials invalid', { code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN' }));
    expect(signIn).toMatchObject({ setup: true, permanent: false, responseCode: 535 });
    expect(isUnknownUser(signIn)).toBe(false);
    const greeting = toTransportError(smtpError('Invalid greeting: 554 no service', { code: 'EPROTOCOL', responseCode: 554, command: 'CONN' }));
    expect(greeting).toMatchObject({ setup: true, permanent: false });
    const sender = toTransportError(smtpError('Mail command failed: 550 5.7.1 Sender address rejected', { code: 'EENVELOPE', responseCode: 550, command: 'MAIL FROM' }));
    expect(sender).toMatchObject({ setup: true, permanent: false });

    const recipient = toTransportError(smtpError('Recipient command failed: 550 5.1.1 user unknown', { code: 'EENVELOPE', responseCode: 550, command: 'RCPT TO' }));
    expect(recipient).toMatchObject({ setup: false, permanent: true, responseCode: 550 });
    const content = toTransportError(smtpError('Message failed: 554 5.7.1 rejected', { code: 'EMESSAGE', responseCode: 554, command: 'DATA' }));
    expect(content).toMatchObject({ setup: false, permanent: true });
    const later = toTransportError(smtpError('Recipient command failed: 452 4.2.2 over quota', { code: 'EENVELOPE', responseCode: 452, command: 'RCPT TO' }));
    expect(later).toMatchObject({ setup: false, permanent: false });
  });

  it('removes addresses from the message', () => {
    const e = toTransportError(Object.assign(new Error('550 5.1.1 <priya@example.com>: Recipient address rejected'), { responseCode: 550 }));
    expect(e.message).toBe('550 5.1.1 <[address]>: Recipient address rejected');
    expect(e).toBeInstanceOf(TransportError);
  });

  it('recognises "no such user" failures', () => {
    expect(isUnknownUser(new TransportError('550 5.1.1 user unknown', true, 550))).toBe(true);
    expect(isUnknownUser(new TransportError('553 mailbox name not allowed', true, 553))).toBe(true);
    expect(isUnknownUser(new TransportError('551 user not local', true, 551))).toBe(true);
    expect(isUnknownUser(new TransportError('550 5.7.1 message rejected as spam', true, 550))).toBe(false);
    expect(isUnknownUser(new TransportError('552 mailbox full', true, 552))).toBe(false);
    expect(isUnknownUser(new TransportError('450 4.1.1 try later', false, 450))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// A minimal SMTP server, enough for nodemailer: it rejects addresses containing "unknown".
// ---------------------------------------------------------------------------

interface Received {
  from: string;
  to: string[];
  data: string;
}

function fakeSmtp(received: Received[], opts: { refuseLogin?: boolean } = {}): Server {
  return createServer((socket: Socket) => {
    let buffer = '';
    let inData = false;
    let current: Received = { from: '', to: [], data: '' };
    const reply = (line: string): void => {
      socket.write(`${line}\r\n`);
    };
    reply('220 fake.local ESMTP');
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let index: number;
      while ((index = buffer.indexOf('\r\n')) !== -1) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            received.push(current);
            current = { from: '', to: [], data: '' };
            reply('250 2.0.0 Ok: queued');
          } else {
            current.data += `${line.startsWith('..') ? line.slice(1) : line}\n`;
          }
          continue;
        }
        const command = line.slice(0, 4).toUpperCase();
        if (command === 'EHLO' || command === 'HELO') reply(opts.refuseLogin ? '250-fake.local\r\n250 AUTH PLAIN LOGIN' : '250 fake.local');
        else if (command === 'AUTH') reply('535 5.7.8 Authentication credentials invalid');
        else if (command === 'MAIL') {
          current = { from: line, to: [], data: '' };
          reply('250 2.1.0 Ok');
        } else if (command === 'RCPT') {
          if (line.toLowerCase().includes('unknown')) reply('550 5.1.1 <unknown@example.com>: Recipient address rejected: User unknown');
          else {
            current.to.push(line);
            reply('250 2.1.5 Ok');
          }
        } else if (command === 'DATA') {
          inData = true;
          reply('354 End data with <CR><LF>.<CR><LF>');
        } else if (command === 'QUIT') {
          reply('221 2.0.0 Bye');
          socket.end();
        } else reply('250 2.0.0 Ok');
      }
    });
    socket.on('error', () => undefined);
  });
}

describe('SMTP transport', () => {
  const received: Received[] = [];
  const server = fakeSmtp(received);
  let port = 0;

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    port = typeof address === 'object' && address ? address.port : 0;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('sends through a pooled connection and maps a 550 to a permanent failure', async () => {
    const transport = createTransport(testConfig({ MAIL_TRANSPORT: 'smtp', SMTP_URL: `smtp://127.0.0.1:${port}` }));
    expect(transport.name).toBe('smtp');
    try {
      const { messageId } = await transport.send(message());
      expect(messageId).not.toMatch(/[<>]/);
      expect(received).toHaveLength(1);
      expect(received[0]?.to).toEqual(['RCPT TO:<priya@example.com>']);
      expect(received[0]?.data).toContain(`Message-ID: <${messageId}>`);
      expect(received[0]?.data).toContain('List-Unsubscribe-Post: List-Unsubscribe=One-Click');

      const failure = await transport.send(message({ to: 'unknown@example.com' })).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(TransportError);
      expect(failure).toMatchObject({ permanent: true, responseCode: 550 });
      expect((failure as TransportError).message).not.toContain('unknown@example.com');
      expect(isUnknownUser(failure as TransportError)).toBe(true);
    } finally {
      await transport.close?.();
    }
  });

  it('reports a refused sign-in as a setup error, not as a failure of the recipient', async () => {
    const refusing = fakeSmtp([], { refuseLogin: true });
    await new Promise<void>((resolve) => refusing.listen(0, '127.0.0.1', resolve));
    const address = refusing.address();
    const refusingPort = typeof address === 'object' && address ? address.port : 0;
    const transport = createTransport(testConfig({ MAIL_TRANSPORT: 'smtp', SMTP_URL: `smtp://user:wrong-password@127.0.0.1:${refusingPort}` }));
    try {
      const failure = await transport.send(message()).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(TransportError);
      expect(failure).toMatchObject({ setup: true, permanent: false, responseCode: 535 });
      expect((failure as TransportError).message).not.toContain('wrong-password');
    } finally {
      await transport.close?.();
      await new Promise<void>((resolve) => refusing.close(() => resolve()));
    }
  });
});
