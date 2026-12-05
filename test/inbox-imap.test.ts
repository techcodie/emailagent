import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { assertPublicHost, imapOptions } from '../src/inbox/imap-mailbox.js';
import { MailboxError } from '../src/inbox/mailbox.js';
import { setMailboxFactory, testMailbox } from '../src/inbox/service.js';
import { inboxSetup } from './helpers/inbox.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});
afterEach(() => setMailboxFactory(null));

describe('mail servers inside the network are refused', () => {
  it.each(['localhost', '127.0.0.1', '10.0.0.5', '192.168.1.20', '169.254.169.254', '::1', 'mail.internal'])('refuses %s', async (host) => {
    await expect(assertPublicHost(host, false)).rejects.toBeInstanceOf(MailboxError);
  });

  it('allows them only when private addresses are switched on (tests, local mail servers)', async () => {
    await expect(assertPublicHost('127.0.0.1', true)).resolves.toBeUndefined();
  });

  it('"Check the inbox connection" explains the refusal in plain words', async () => {
    const { rt } = inboxSetup();
    setMailboxFactory(null);
    const result = await testMailbox(rt, { host: '10.0.0.5', port: 993, security: 'tls', username: 'hello@mail.example.com', password: 'made-up-password', sameAsSmtp: false });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/not allowed/);
    expect(result.hint).toBeTruthy();
  });

  it('needs a password before trying', async () => {
    const { rt } = inboxSetup();
    const result = await testMailbox(rt, { host: 'imap.example.com', port: 993, security: 'tls', username: 'someone-new@example.com', sameAsSmtp: false });
    expect(result).toMatchObject({ ok: false, message: 'The inbox password is missing.' });
  });
});

describe('encryption of the inbox connection', () => {
  const base = { host: 'imap.example.com', user: 'hello@example.com', pass: 'made-up-password', folder: 'INBOX' };

  it('requires the STARTTLS upgrade when the connection does not start with TLS', () => {
    expect(imapOptions({ ...base, port: 143, secure: false })).toMatchObject({ secure: false, doSTARTTLS: true });
  });

  it('uses TLS from the start on port 993, without STARTTLS', () => {
    const options = imapOptions({ ...base, port: 993, secure: true });
    expect(options.secure).toBe(true);
    expect(options.doSTARTTLS).toBeUndefined();
  });
});
