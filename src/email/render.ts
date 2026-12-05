import type { Config } from '../config.js';
import type { EmailContent, RenderedEmail } from '../types.js';
import { parseHttpUrl } from '../util/urls.js';

export { previewLinks } from '../links.js';

export interface RenderRecipient {
  contactId: number | null;
  email: string;
  firstName: string | null;
  /** When the person agreed to these emails (ISO). Shown in the footer. */
  consentAt: string | null;
}

export interface RenderLinks {
  unsubscribeUrl: string;
  clickUrl: string;
}

export type RenderInput = EmailContent & { campaignId: number | null; featureId: string; segment: string };

const FONT_STACK = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";
const TEXT_COLOR = '#1f2328';
const MUTED_COLOR = '#5f6368';
const LINK_COLOR = '#1a56db';
const PREHEADER_PADDING = '&zwnj;&nbsp;'.repeat(90);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'miss', 'mx', 'dr', 'prof', 'shri', 'sri', 'smt', 'kumari', 'sir', 'madam']);
const NAME_RE = /^\p{L}[\p{L}\p{M}'’-]*$/u;

const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

/** Escapes text for HTML element content and double-quoted attributes. */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

/** Makes a value safe for a mail header: no CR, LF or other control characters. */
export function headerValue(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/**
 * The first name to greet someone with, or null when we cannot tell ("Hello," is used then).
 * Skips titles such as "Dr" and "Smt", and fixes ALL-CAPS or all-lowercase names.
 */
export function firstNameOf(name: string | null): string | null {
  if (!name) return null;
  const words = name
    .normalize('NFC')
    .split(/\s+/)
    .map((w) => w.replace(/^[.,;:'’"()-]+|[.,;:'’"()-]+$/g, ''))
    .filter(Boolean);
  const first = words.find((w) => !HONORIFICS.has(w.toLowerCase()));
  if (!first || !NAME_RE.test(first)) return null;
  const length = [...first].length;
  if (length < 2 || length > 40) return null;
  const sameCase = first === first.toLowerCase() || first === first.toUpperCase();
  if (!sameCase) return first;
  const [head = '', ...rest] = [...first.toLowerCase()];
  return head.toUpperCase() + rest.join('');
}

/** A made-up reader for previews and test sends. It has no contact id, so nothing is recorded. */
export function sampleRecipient(): RenderRecipient {
  return { contactId: null, email: 'priya@example.com', firstName: 'Priya', consentAt: '2026-11-01T04:30:00.000Z' };
}

/**
 * Builds the letter-style email (plan 3.4, 5.3 and 6.0): greeting, paragraphs 1 and 2, the image,
 * paragraph 3, one plain text link, the sign-off and the footer. Every dynamic value is escaped.
 */
export function renderEmail(
  campaign: RenderInput,
  cfg: Config,
  recipient: RenderRecipient,
  links: RenderLinks,
): RenderedEmail {
  const subject = headerValue(campaign.subject);
  const greeting = recipient.firstName ? `Hi ${recipient.firstName},` : 'Hello,';
  const paragraphs = campaign.paragraphs.map((p) => p.trim()).filter(Boolean);
  const footer = footerLines(cfg, recipient);
  return {
    subject,
    html: renderHtml(campaign, cfg, { subject, greeting, paragraphs, footer, links }),
    text: renderText(campaign, cfg, { greeting, paragraphs, footer, links }),
    headers: renderHeaders(campaign, cfg, links),
  };
}

interface Parts {
  greeting: string;
  paragraphs: string[];
  footer: Footer;
  links: RenderLinks;
}

interface Footer {
  why: string;
  who: string;
  privacy: string;
  objection: string;
}

function footerLines(cfg: Config, recipient: RenderRecipient): Footer {
  const p = cfg.platform;
  const day = recipient.consentAt ? formatDay(recipient.consentAt, cfg.schedule.timezone) : null;
  return {
    why: day
      ? `You are getting this email because you asked ${p.name} for feature emails on ${day}.`
      : `You are getting this email because you asked ${p.name} for feature emails.`,
    who: `${p.legalName}, ${p.postalAddress}. This is a promotional email.`,
    privacy: `Privacy: ${p.privacyEmail}`,
    objection: 'You can object to these emails at any time.',
  };
}

/** "1 Nov 2026" in the configured time zone, or null for an unreadable date. */
function formatDay(iso: string, timezone: string): string | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
  }).formatToParts(new Date(ms));
  const get = (type: string): number => Number(parts.find((part) => part.type === type)?.value);
  const month = MONTHS[get('month') - 1];
  return month ? `${get('day')} ${month} ${get('year')}` : null;
}

function renderHtml(campaign: RenderInput, cfg: Config, parts: Parts & { subject: string }): string {
  const e = escapeHtml;
  const p = (html: string, margin = '0 0 16px 0'): string => `<p style="margin:${margin};">${html}</p>`;
  const body: string[] = [p(e(parts.greeting))];
  parts.paragraphs.forEach((text, i) => {
    body.push(p(e(text)));
    if (i === 1) body.push(imageHtml(campaign));
  });
  if (parts.paragraphs.length < 2) body.push(imageHtml(campaign));
  const link = `<a href="${e(parts.links.clickUrl)}" class="ea-link" style="color:${LINK_COLOR};text-decoration:underline;">${e(oneLine(campaign.linkText))}</a>`;
  body.push(p(link), p(e(`The ${cfg.platform.name} team`), '24px 0 24px 0'));

  const f = parts.footer;
  const unsubscribe = `Unsubscribe with one click: <a href="${e(parts.links.unsubscribeUrl)}" class="ea-muted" style="color:${MUTED_COLOR};text-decoration:underline;">unsubscribe</a>`;
  const footer = [e(f.why), e(f.who), unsubscribe, e(f.privacy), e(f.objection)].map((line) => p(line, '0 0 8px 0'));

  const textCell = cell('ea-text', `padding:0 20px 8px 20px;font-family:${FONT_STACK};font-size:16px;line-height:24px;color:${TEXT_COLOR};text-align:left;`, body);
  const footerCell = cell('ea-muted', `padding:16px 20px 0 20px;border-top:1px solid #e3e3e3;font-family:${FONT_STACK};font-size:13px;line-height:20px;color:${MUTED_COLOR};text-align:left;`, footer);
  const preheader = `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${e(headerValue(campaign.preheader))}${PREHEADER_PADDING}</div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light dark">
<meta name="supported-color-schemes" content="light dark">
<meta name="x-apple-disable-message-reformatting">
<title>${e(parts.subject)}</title>
<style>
@media (prefers-color-scheme: dark) {
  .ea-bg { background-color: #121212 !important; }
  .ea-text { color: #e8eaed !important; }
  .ea-muted { color: #b0b3b8 !important; }
  .ea-link { color: #8ab4f8 !important; }
}
</style>
</head>
<body class="ea-bg" style="margin:0;padding:0;background-color:#ffffff;">
${preheader}
<table role="presentation" class="ea-bg" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;background-color:#ffffff;">
<tr>
<td align="center" style="padding:24px 12px;">
<!--[if mso]><table role="presentation" width="600" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td><![endif]-->
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;margin:0 auto;">
<tr>
${textCell}
</tr>
<tr>
${footerCell}
</tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td>
</tr>
</table>
</body>
</html>
`;
}

function cell(className: string, style: string, content: string[]): string {
  return `<td class="${className}" style="${style}">\n${content.filter(Boolean).join('\n')}\n</td>`;
}

function imageHtml(campaign: RenderInput): string {
  const image = campaign.image;
  if (!image || !parseHttpUrl(image.url)) return '';
  const e = escapeHtml;
  const src = e(image.url);
  const alt = e(image.alt);
  // Outlook on Windows ignores max-width, so it gets its own fixed-width copy. Every other mail app
  // gets a fluid image with no pixel width: when images are blocked, some apps keep the box of a
  // width="560" attribute and the email becomes wider than a phone screen.
  return `<p style="margin:0 0 16px 0;"><!--[if mso]><img src="${src}" width="560" alt="${alt}" style="display:block;border:0;outline:none;text-decoration:none;"><![endif]--><!--[if !mso]><!--><img src="${src}" width="100%" alt="${alt}" style="display:block;width:100%;max-width:560px;height:auto;border:0;outline:none;text-decoration:none;"><!--<![endif]--></p>`;
}

function renderText(campaign: RenderInput, cfg: Config, parts: Parts): string {
  const f = parts.footer;
  return [
    parts.greeting,
    ...parts.paragraphs,
    `${oneLine(campaign.linkText)}: ${parts.links.clickUrl}`,
    `The ${cfg.platform.name} team`,
    [f.why, f.who, `Unsubscribe with one click: ${parts.links.unsubscribeUrl}`, f.privacy, f.objection].join('\n'),
  ].join('\n\n').concat('\n');
}

function renderHeaders(campaign: RenderInput, cfg: Config, links: RenderLinks): Record<string, string> {
  const headers: Record<string, string> = {
    'List-Unsubscribe': `<${headerValue(links.unsubscribeUrl)}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    'Feedback-ID': headerValue(
      `${campaign.campaignId ?? 'preview'}:${campaign.segment}:feature:${slug(cfg.platform.name)}`,
    ),
  };
  if (cfg.mail.sesConfigurationSet) {
    headers['X-SES-CONFIGURATION-SET'] = headerValue(cfg.mail.sesConfigurationSet);
  }
  return headers;
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

function slug(value: string): string {
  return (
    value
      .normalize('NFKD')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'platform'
  );
}
