import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createTransport, MemoryTransport, messageIdFor } from '../src/send/transport.js';
import type { OutgoingMessage } from '../src/types.js';
import { testConfig } from './helpers/config.js';

const message = (headers: Record<string, string> = {}): OutgoingMessage => ({
  from: 'Example Platform <hello@mail.example.com>',
  to: 'reader@example.org',
  replyTo: null,
  subject: 'Hello',
  html: '<p>Hello</p>',
  text: 'Hello',
  headers,
});

describe('Message-ID on every email', () => {
  it('makes <uuid@mail-from-domain> and writes it into the .eml file', async () => {
    const outbox = mkdtempSync(join(tmpdir(), 'emailagent-msgid-'));
    const transport = createTransport(testConfig({ OUTBOX_DIR: outbox }));
    const { messageId } = await transport.send(message());
    expect(messageId).toMatch(/^[0-9a-f-]{36}@mail\.example\.com$/);
    const [file] = readdirSync(outbox);
    expect(readFileSync(join(outbox, file ?? ''), 'utf8')).toContain(`Message-ID: <${messageId}>`);
  });

  it('uses the Message-ID header the caller chose, once', async () => {
    const outbox = mkdtempSync(join(tmpdir(), 'emailagent-msgid-'));
    const transport = createTransport(testConfig({ OUTBOX_DIR: outbox }));
    const { messageId } = await transport.send(message({ 'Message-ID': '<reply-1@mail.example.com>', 'In-Reply-To': '<abc@example.org>' }));
    expect(messageId).toBe('reply-1@mail.example.com');
    const text = readFileSync(join(outbox, readdirSync(outbox)[0] ?? ''), 'utf8');
    expect(text.match(/^Message-ID:/gim)).toHaveLength(1);
    expect(text).toContain('In-Reply-To: <abc@example.org>');
    expect(messageIdFor(message({ 'message-id': 'x@y.z' }))).toBe('<x@y.z>');
    expect((await new MemoryTransport().send(message({ 'Message-ID': '<m@example.com>' }))).messageId).toBe('m@example.com');
  });

  it('requires TLS for smtp:// except on this computer', () => {
    expect(testConfig({ MAIL_TRANSPORT: 'smtp', SMTP_URL: 'smtp://u:p@smtp.example.com:587' }).mail.requireTls).toBe(true);
    expect(testConfig({ MAIL_TRANSPORT: 'smtp', SMTP_URL: 'smtps://u:p@smtp.example.com:465' }).mail.requireTls).toBe(false);
    expect(testConfig({ MAIL_TRANSPORT: 'smtp', SMTP_URL: 'smtp://127.0.0.1:2525' }).mail.requireTls).toBe(false);
  });
});
