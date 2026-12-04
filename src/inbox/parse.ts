/**
 * Reads an incoming email. Nothing in it is trusted: the text is kept as plain text, and the HTML
 * is cleaned here, once, at receipt (an allow-list of text tags, safe links, no scripts, styles,
 * forms or frames). The app shows the text escaped and the HTML only in a sandboxed frame.
 */
import { simpleParser, type AddressObject, type ParsedMail } from 'mailparser';
import sanitizeHtml from 'sanitize-html';
import { normalizeEmail } from '../util/crypto.js';
import { bareMessageId } from '../send/transport.js';

export interface ParsedIncoming {
  messageId: string | null;
  inReplyTo: string | null;
  /** In-Reply-To first, then References newest first, bare ids, no repeats. */
  refs: string[];
  references: string[];
  fromEmail: string | null;
  fromName: string | null;
  to: string[];
  subject: string;
  date: Date | null;
  text: string;
  htmlSafe: string | null;
  hasRemoteImages: boolean;
  /** Header names in lower case, values as text (for auto-reply checks). */
  headers: Record<string, string>;
  /** A delivery report (multipart/report; report-type=delivery-status). */
  isDeliveryReport: boolean;
  /** Text of the machine-readable parts of a report, for bounces.ts. */
  reportText: string;
}

const TEXT_MAX = 100_000;
const HTML_MAX = 300_000;

export async function parseMail(raw: Buffer): Promise<ParsedIncoming> {
  const mail = await simpleParser(raw, { keepDeliveryStatus: true, skipImageLinks: true, keepCidLinks: true, maxHtmlLengthToParse: 1_000_000 });
  const headers = headerMap(mail);
  const contentType = headers['content-type'] ?? '';
  const isDeliveryReport = /multipart\/report/i.test(contentType) && /report-type\s*=\s*"?delivery-status/i.test(contentType);
  const from = firstAddress(mail.from);
  const inReplyTo = mail.inReplyTo ? firstId(mail.inReplyTo) : null;
  const references = idList(mail.references);
  const refs = unique([...(inReplyTo ? [inReplyTo] : []), ...[...references].reverse()]);
  const html = typeof mail.html === 'string' && mail.html.trim() ? cleanHtml(mail.html.slice(0, HTML_MAX)) : null;
  return {
    messageId: mail.messageId ? bareMessageId(mail.messageId) : null,
    inReplyTo,
    refs,
    references,
    fromEmail: from?.address ? normalizeEmail(from.address) : null,
    fromName: from?.name?.trim() ? from.name.trim().slice(0, 120) : null,
    to: addressList(mail.to),
    subject: (mail.subject ?? '').replace(/\s+/g, ' ').trim().slice(0, 300),
    date: mail.date ?? null,
    text: plainText(mail).slice(0, TEXT_MAX),
    htmlSafe: html?.html ?? null,
    hasRemoteImages: html?.remoteImages ?? false,
    headers,
    isDeliveryReport,
    reportText: isDeliveryReport ? reportText(mail, raw) : '',
  };
}

/** The allow-list of §6 rule 5. Remote images are kept (blocked by the frame's policy until "Show images"). */
export function cleanHtml(dirty: string): { html: string; remoteImages: boolean } {
  let remoteImages = false;
  const html = sanitizeHtml(dirty, {
    allowedTags: [
      'p', 'br', 'div', 'span', 'b', 'strong', 'i', 'em', 'u', 's', 'small', 'sub', 'sup', 'blockquote', 'pre', 'code',
      'ul', 'ol', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'hr', 'a', 'img', 'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
      'caption', 'font', 'center',
    ],
    allowedAttributes: {
      a: ['href', 'title', 'rel', 'target'],
      img: ['src', 'alt', 'width', 'height'],
      td: ['colspan', 'rowspan', 'align', 'valign'],
      th: ['colspan', 'rowspan', 'align', 'valign'],
      table: ['width', 'cellpadding', 'cellspacing', 'border'],
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { img: ['https', 'cid'], a: ['http', 'https', 'mailto'] },
    allowProtocolRelative: false,
    disallowedTagsMode: 'discard',
    transformTags: {
      // Links open outside the frame, and tell the other site nothing about us.
      a: (tagName, attribs) => ({ tagName, attribs: { ...attribs, rel: 'noopener noreferrer nofollow', target: '_blank' } }),
    },
    exclusiveFilter: (frame) => {
      if (frame.tag === 'img' && /^https:/i.test(frame.attribs.src ?? '')) remoteImages = true;
      return false;
    },
  });
  return { html, remoteImages };
}

function plainText(mail: ParsedMail): string {
  const text = (mail.text ?? '').replace(/\r\n?/g, '\n');
  if (text.trim()) return text.trim();
  if (typeof mail.html === 'string') return htmlToText(mail.html);
  return '';
}

/** A last resort when mailparser gave no text: tags out, entities decoded by sanitize-html. */
function htmlToText(html: string): string {
  const withBreaks = html.replace(/<\s*(br|\/p|\/div|\/li|\/tr|\/h\d)\b[^>]*>/gi, '\n');
  const text = sanitizeHtml(withBreaks, { allowedTags: [], allowedAttributes: {}, disallowedTagsMode: 'discard' });
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function headerMap(mail: ParsedMail): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of mail.headerLines ?? []) {
    const value = line.line.slice(line.line.indexOf(':') + 1).replace(/\r?\n[ \t]+/g, ' ').trim();
    out[line.key.toLowerCase()] = value.slice(0, 2000);
  }
  return out;
}

function firstAddress(value: AddressObject | undefined): { address?: string; name: string } | null {
  return value?.value[0] ?? null;
}

function addressList(value: AddressObject | AddressObject[] | undefined): string[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list.flatMap((a) => a.value.map((v) => (v.address ? normalizeEmail(v.address) : ''))).filter(Boolean).slice(0, 50);
}

function firstId(value: string): string | null {
  return idList(value)[0] ?? null;
}

function idList(value: string | string[] | undefined): string[] {
  const parts = Array.isArray(value) ? value : value ? [value] : [];
  const ids: string[] = [];
  for (const part of parts) {
    const found = part.match(/<[^<>\s]+>/g);
    if (found) ids.push(...found.map(bareMessageId));
    else if (part.trim()) ids.push(...part.trim().split(/\s+/).map(bareMessageId));
  }
  return unique(ids.filter((id) => id.length > 0 && id.length <= 300)).slice(0, 50);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

/** The delivery-status part and the returned headers, as text (they are short and mostly ASCII). */
function reportText(mail: ParsedMail, raw: Buffer): string {
  const parts = mail.attachments
    .filter((a) => /message\/(delivery-status|rfc822|global-delivery-status)|text\/rfc822-headers/i.test(a.contentType))
    .map((a) => a.content.toString('utf8'));
  // Some servers send the report as plain text parts that mailparser merges into the body.
  const source = raw.toString('latin1').slice(0, 200_000);
  const bodyStart = source.search(/\r?\n\r?\n/);
  const joined = [...parts, mail.text ?? '', bodyStart >= 0 ? source.slice(bodyStart) : ''].join('\n');
  return joined.slice(0, 400_000);
}
