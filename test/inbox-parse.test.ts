import { describe, expect, it } from 'vitest';
import { cleanHtml, parseMail } from '../src/inbox/parse.js';
import { rawBounce, rawReply } from './helpers/inbox.js';

describe('reading an incoming email', () => {
  it('reads a plain reply with its threading headers', async () => {
    const mail = await parseMail(Buffer.from(rawReply({ text: 'Hello there', messageId: 'a1@example.net', references: ['x@a', 'y@b'], inReplyTo: 'y@b' })));
    expect(mail.messageId).toBe('a1@example.net');
    expect(mail.inReplyTo).toBe('y@b');
    expect(mail.references).toEqual(['x@a', 'y@b']);
    expect(mail.refs[0]).toBe('y@b');
    expect(mail.fromEmail).toBe('meera@example.net');
    expect(mail.fromName).toBe('Meera Nair');
    expect(mail.text).toBe('Hello there');
    expect(mail.htmlSafe).toBeNull();
    expect(mail.isDeliveryReport).toBe(false);
  });

  it('gives text for an HTML-only email', async () => {
    const mail = await parseMail(Buffer.from(rawReply({ html: '<p>Hi <b>team</b>,</p><p>Interested!</p>' })));
    expect(mail.text).toContain('Interested!');
    expect(mail.htmlSafe).toContain('<b>team</b>');
  });

  it('keeps both parts of a multipart email', async () => {
    const mail = await parseMail(Buffer.from(rawReply({ text: 'Plain part', html: '<p>HTML part</p>' })));
    expect(mail.text).toBe('Plain part');
    expect(mail.htmlSafe).toContain('HTML part');
  });

  it('strips scripts, styles, event handlers, forms and frames', () => {
    const { html } = cleanHtml(
      '<style>body{display:none}</style><script>alert(1)</script><p onclick="x()" style="color:red">Hi</p>' +
        '<form action="https://evil.example"><input name="p"></form><iframe src="https://evil.example"></iframe>' +
        '<a href="javascript:alert(1)">bad</a><a href="https://www.example.com">good</a>',
    );
    expect(html).not.toMatch(/script|style|onclick|form|input|iframe|javascript/i);
    expect(html).toContain('<p>Hi</p>');
    expect(html).toContain('href="https://www.example.com"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });

  it('counts remote images and drops insecure ones', () => {
    const remote = cleanHtml('<img src="https://track.example/pixel.gif"><img src="http://plain.example/a.png">');
    expect(remote.remoteImages).toBe(true);
    expect(remote.html).not.toContain('http://plain.example');
    expect(cleanHtml('<p>No images</p>').remoteImages).toBe(false);
  });

  it('recognises a delivery report', async () => {
    const mail = await parseMail(Buffer.from(rawBounce({ recipient: 'meera@example.net', status: '5.1.1', originalMessageId: 'abc@mail.example.com' })));
    expect(mail.isDeliveryReport).toBe(true);
    expect(mail.reportText).toMatch(/Status: 5\.1\.1/);
  });
});
