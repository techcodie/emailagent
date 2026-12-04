import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { EmailContent } from '../types.js';

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function sha256Hex(input: string | Buffer): string {
  return createHash('sha256').update(input).digest('hex');
}

/** Hash used for the "do not email" list, so an entry can outlive the contact record. */
export function emailHash(email: string): string {
  return sha256Hex(normalizeEmail(email));
}

export function randomSecret(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Fingerprint of exactly what readers will see. Approval locks this value. */
export function contentHash(content: EmailContent, featureId: string, segment: string): string {
  const canonical = JSON.stringify({
    featureId,
    segment,
    subject: content.subject,
    preheader: content.preheader,
    paragraphs: content.paragraphs,
    linkText: content.linkText,
    linkUrl: content.linkUrl,
    image: content.image
      ? { id: content.image.id, url: content.image.url, alt: content.image.alt }
      : null,
  });
  return sha256Hex(canonical);
}

// ---------------------------------------------------------------------------
// Signed URL tokens (approval, unsubscribe, click links)
// Format: base64url(JSON payload) "." base64url(HMAC-SHA256)
// ---------------------------------------------------------------------------

export type TokenPurpose = 'approve' | 'unsubscribe' | 'click';
export type TokenPayload = Record<string, string | number>;

const PURPOSE_CODE: Record<TokenPurpose, string> = { approve: 'a', unsubscribe: 'u', click: 'k' };

export function signToken(
  secret: string,
  purpose: TokenPurpose,
  payload: TokenPayload,
  opts: { ttlSeconds?: number; now?: number } = {},
): string {
  const body: TokenPayload = { ...payload, p: PURPOSE_CODE[purpose] };
  if (opts.ttlSeconds !== undefined) {
    body.x = Math.floor((opts.now ?? Date.now()) / 1000) + Math.max(0, Math.floor(opts.ttlSeconds));
  }
  const data = Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
  return `${data}.${mac(secret, data)}`;
}

/** Returns the payload when the token is genuine, for this purpose, and not expired; otherwise null. */
export function verifyToken(
  secret: string,
  purpose: TokenPurpose,
  token: string,
  now: number = Date.now(),
): TokenPayload | null {
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) return null;
  const dot = token.indexOf('.');
  if (dot <= 0 || dot !== token.lastIndexOf('.')) return null;
  const data = token.slice(0, dot);
  const expected = Buffer.from(mac(secret, data), 'utf8');
  const given = Buffer.from(token.slice(dot + 1), 'utf8');
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  let body: unknown;
  try {
    body = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  const payload = body as TokenPayload;
  if (payload.p !== PURPOSE_CODE[purpose]) return null;
  if (payload.x !== undefined && (typeof payload.x !== 'number' || payload.x * 1000 < now)) {
    return null;
  }
  return payload;
}

function mac(secret: string, data: string): string {
  return createHmac('sha256', secret).update(data).digest('base64url');
}
