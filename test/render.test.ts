import { describe, expect, it } from 'vitest';
import { firstNameOf, previewLinks, renderEmail, sampleRecipient, type RenderInput, type RenderLinks } from '../src/email/render.js';
import { testConfig } from './helpers/config.js';

const cfg = testConfig();

/** The HTML every mail app but Outlook on Windows reads: Outlook-only conditional blocks removed. */
function withoutOutlookOnly(html: string): string {
  return html.replace(/<!--\[if mso\]>[\s\S]*?<!\[endif\]-->/g, '');
}

function input(overrides: Partial<RenderInput> = {}): RenderInput {
  return {
    campaignId: 12,
    featureId: 'fabric-library',
    segment: 'fashion',
    subject: 'Find any fabric in seconds',
    preheader: 'Search by colour, weave and weight',
    paragraphs: ['Paragraph one about the problem.', 'Paragraph two about the feature.', 'Paragraph three on what to do next.'],
    linkText: 'Open the fabric library',
    linkUrl: 'https://www.example.com/fabrics',
    image: { id: 'fabric-grid', url: 'https://cdn.example.com/email/fabric-grid.png', alt: 'The fabric library showing swatches' },
    ...overrides,
  };
}

const links: RenderLinks = {
  unsubscribeUrl: 'https://agent.example.com/u/token-abc',
  clickUrl: 'https://agent.example.com/c/token-xyz',
};

const priya = { contactId: 7, email: 'priya@example.com', firstName: 'Priya', consentAt: '2026-11-01T04:30:00.000Z' };

describe('renderEmail', () => {
  it('builds a letter: greeting, two paragraphs, the image, the third paragraph, one link and the sign-off', () => {
    const email = renderEmail(input(), cfg, priya, links);
    const html = email.html;
    const order = [
      'Hi Priya,',
      'Paragraph one',
      'Paragraph two',
      '<img src="https://cdn.example.com/email/fabric-grid.png" width="100%" alt="The fabric library showing swatches"',
      'Paragraph three',
      '<a href="https://agent.example.com/c/token-xyz"',
      'The Example Platform team',
    ].map((needle) => html.indexOf(needle));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(html).toContain('max-width:560px');
    expect(html).toContain('max-width:600px');
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toContain('text-decoration:underline');
    // Exactly one content link plus the unsubscribe link; one image; no remote fonts or pixels.
    expect(html.match(/<a\s/g)).toHaveLength(2);
    expect(withoutOutlookOnly(html).match(/<img\s/g)).toHaveLength(1);
    expect(html).not.toMatch(/<link|@import|fonts\.googleapis|url\(/i);
  });

  it('fits a 390px phone even when images are blocked: no fixed width wider than the screen outside Outlook-only code', () => {
    const { html } = renderEmail(input({ paragraphs: ['One.', 'Two.', 'Three.'] }), cfg, priya, links);
    const visible = withoutOutlookOnly(html);
    expect(visible).toContain('<img src="https://cdn.example.com/email/fabric-grid.png" width="100%"');
    const attrWidths = [...visible.matchAll(/\swidth="(\d+)"/g)].map((m) => Number(m[1]));
    const cssWidths = [...visible.matchAll(/(?<![-\w])width:\s*(\d+)px/g)].map((m) => Number(m[1]));
    expect([...attrWidths, ...cssWidths].filter((w) => w > 390)).toEqual([]);
    // Outlook on Windows ignores max-width, so it keeps a fixed 600px column and a 560px image.
    expect(html).toContain('<!--[if mso]><table role="presentation" width="600"');
    expect(html).toMatch(/<!--\[if mso\]><img [^>]*width="560"/);
  });

  it('greets with "Hello," when the first name is unknown, and leaves the image out when there is none', () => {
    const email = renderEmail(input({ image: null }), cfg, { ...priya, firstName: null }, links);
    expect(email.html).toContain('Hello,');
    expect(email.html).not.toContain('Hi ');
    expect(email.html).not.toContain('<img');
    expect(email.text.startsWith('Hello,\n\n')).toBe(true);
  });

  it('hides the preheader and pads it so the body does not leak into the inbox preview', () => {
    const { html } = renderEmail(input(), cfg, priya, links);
    expect(html).toMatch(/<div style="display:none;[^"]*">Search by colour, weave and weight(&zwnj;&nbsp;)+<\/div>/);
  });

  it('escapes every dynamic value, attributes included', () => {
    const email = renderEmail(
      input({
        subject: 'Tags <b>& "quotes"',
        paragraphs: ['<script>alert("x")</script> it\'s "quoted"', 'Two', 'Three'],
        linkText: 'Open <the> "library"',
        image: { id: 'i', url: 'https://cdn.example.com/a.png?x="y"&z=1', alt: 'Alt with "quotes" and <tags>' },
      }),
      cfg,
      { ...priya, firstName: '<Priya>' },
      { unsubscribeUrl: 'https://agent.example.com/u/a"b', clickUrl: 'https://agent.example.com/c/"><script>' },
    );
    const html = email.html;
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; it&#39;s &quot;quoted&quot;');
    expect(html).toContain('<title>Tags &lt;b&gt;&amp; &quot;quotes&quot;</title>');
    expect(html).toContain('Open &lt;the&gt; &quot;library&quot;');
    expect(html).toContain('alt="Alt with &quot;quotes&quot; and &lt;tags&gt;"');
    expect(html).toContain('src="https://cdn.example.com/a.png?x=&quot;y&quot;&amp;z=1"');
    expect(html).toContain('href="https://agent.example.com/c/&quot;&gt;&lt;script&gt;"');
    expect(html).toContain('href="https://agent.example.com/u/a&quot;b"');
    expect(html).toContain('Hi &lt;Priya&gt;,');
  });

  it('strips line breaks from the subject and every header', () => {
    const email = renderEmail(
      input({ subject: 'Line one\r\nBcc: victim@example.com\nLine three', segment: 'fashion' }),
      cfg,
      priya,
      { ...links, unsubscribeUrl: 'https://agent.example.com/u/abc\r\nX-Evil: 1' },
    );
    expect(email.subject).toBe('Line one Bcc: victim@example.com Line three');
    for (const value of [email.subject, ...Object.values(email.headers)]) {
      expect(value).not.toMatch(/[\r\n]/);
    }
    expect(email.headers['List-Unsubscribe']).toBe('<https://agent.example.com/u/abc X-Evil: 1>');
  });

  it('sets the one-click unsubscribe and feedback headers', () => {
    const email = renderEmail(input(), cfg, priya, links);
    expect(email.headers).toEqual({
      'List-Unsubscribe': '<https://agent.example.com/u/token-abc>',
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      'Feedback-ID': '12:fashion:feature:example-platform',
    });
    const preview = renderEmail(input({ campaignId: null }), testConfig({ SES_CONFIGURATION_SET: 'outreach-events' }), priya, links);
    expect(preview.headers['Feedback-ID']).toBe('preview:fashion:feature:example-platform');
    expect(preview.headers['X-SES-CONFIGURATION-SET']).toBe('outreach-events');
  });

  it('writes the footer with the consent date in the configured time zone', () => {
    // 20:00 UTC on 31 Oct is 01:30 on 1 Nov in India.
    const email = renderEmail(input(), cfg, { ...priya, consentAt: '2026-10-31T20:00:00Z' }, links);
    for (const part of [email.html, email.text]) {
      expect(part).toContain('You are getting this email because you asked Example Platform for feature emails on 1 Nov 2026.');
      expect(part).toContain('Example Platform Private Limited, 12 Example Road, Andheri West, Mumbai 400053, India. This is a promotional email.');
      expect(part).toContain('Privacy: privacy@example.com');
      expect(part).toContain('You can object to these emails at any time.');
    }
    expect(email.html).toContain('Unsubscribe with one click: <a href="https://agent.example.com/u/token-abc"');
    expect(email.text).toContain('Unsubscribe with one click: https://agent.example.com/u/token-abc');
  });

  it('leaves the date out of the footer when the consent date is unknown or unreadable', () => {
    for (const consentAt of [null, 'not a date']) {
      const email = renderEmail(input(), cfg, { ...priya, consentAt }, links);
      expect(email.text).toContain('You are getting this email because you asked Example Platform for feature emails.');
      expect(email.html).toContain('because you asked Example Platform for feature emails.</p>');
    }
  });

  it('mirrors the email in the plain-text part', () => {
    const { text } = renderEmail(input(), cfg, priya, links);
    expect(text).toBe(
      [
        'Hi Priya,',
        'Paragraph one about the problem.',
        'Paragraph two about the feature.',
        'Paragraph three on what to do next.',
        'Open the fabric library: https://agent.example.com/c/token-xyz',
        'The Example Platform team',
        [
          'You are getting this email because you asked Example Platform for feature emails on 1 Nov 2026.',
          'Example Platform Private Limited, 12 Example Road, Andheri West, Mumbai 400053, India. This is a promotional email.',
          'Unsubscribe with one click: https://agent.example.com/u/token-abc',
          'Privacy: privacy@example.com',
          'You can object to these emails at any time.',
        ].join('\n'),
      ].join('\n\n') + '\n',
    );
  });

  it('stays far under 100 KB', () => {
    const long = 'A sentence about the feature that goes on for a while. '.repeat(6);
    const { html, text } = renderEmail(input({ paragraphs: [long, long, long] }), cfg, priya, links);
    expect(Buffer.byteLength(html) + Buffer.byteLength(text)).toBeLessThan(20_000);
  });
});

describe('previews', () => {
  it('uses the preview unsubscribe page and a tagged direct link', () => {
    const none = previewLinks(cfg, null, 'https://www.example.com/fabrics');
    expect(none.unsubscribeUrl).toBe('https://agent.example.com/u/preview');
    const url = new URL(none.clickUrl);
    expect(url.origin + url.pathname).toBe('https://www.example.com/fabrics');
    expect(url.searchParams.get('utm_campaign')).toBe('preview');
    expect(url.searchParams.get('utm_source')).toBe('feature-email');
    expect(url.searchParams.get('utm_medium')).toBe('email');

    const withCampaign = previewLinks(cfg, { id: 4, featureId: 'fabric-library', segment: 'fashion', linkUrl: 'https://old.example.com/' }, 'https://www.example.com/fabrics');
    const tagged = new URL(withCampaign.clickUrl);
    expect(tagged.hostname).toBe('www.example.com');
    expect(tagged.searchParams.get('utm_campaign')).toBe('fabric-library-4');
    expect(tagged.searchParams.get('utm_content')).toBe('fashion');
  });

  it('has a sample reader with no contact id', () => {
    const sample = sampleRecipient();
    expect(sample.firstName).toBe('Priya');
    expect(sample.contactId).toBeNull();
    const email = renderEmail(input({ campaignId: null }), cfg, sample, previewLinks(cfg, null, 'https://www.example.com/fabrics'));
    expect(email.html).toContain('Hi Priya,');
    expect(email.headers['List-Unsubscribe']).toBe('<https://agent.example.com/u/preview>');
  });
});

describe('firstNameOf', () => {
  it('finds a usable first name or gives up', () => {
    expect(firstNameOf('Priya Shah')).toBe('Priya');
    expect(firstNameOf('  priya  shah ')).toBe('Priya');
    expect(firstNameOf('RAHUL KUMAR')).toBe('Rahul');
    expect(firstNameOf('Dr. Anita Rao')).toBe('Anita');
    expect(firstNameOf('Smt Lakshmi Iyer')).toBe('Lakshmi');
    expect(firstNameOf('McKenzie Rao')).toBe('McKenzie');
    expect(firstNameOf("D'Souza")).toBe("D'Souza");
    expect(firstNameOf('प्रिया शाह')).toBe('प्रिया');
    expect(firstNameOf('J. Smith')).toBeNull();
    expect(firstNameOf('priya@example.com')).toBeNull();
    expect(firstNameOf('Studio 42')).toBe('Studio');
    expect(firstNameOf('42')).toBeNull();
    expect(firstNameOf('')).toBeNull();
    expect(firstNameOf(null)).toBeNull();
    expect(firstNameOf('Mr')).toBeNull();
  });
});
