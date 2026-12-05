/**
 * Pictures that "Find features" proposes are shown through the app, never straight from the
 * website: the app's Content-Security-Policy loads pictures from the app only, so content such as
 * a reply can never load a remote picture (which would work as a tracking pixel).
 *
 * Discovery gives the browser /api/features/picture?u=<address>&s=<signature>. The signature is an
 * HMAC of the address with a key derived from TOKEN_SECRET, so the route fetches only addresses
 * that discovery proposed and is never an open proxy. The fetch uses the site's guarded fetcher
 * (allowed hosts only, no private or loopback addresses, every redirect checked again, a timeout,
 * at most 5 MB), and only JPEG, PNG, WebP, GIF and AVIF are passed on, never SVG.
 */
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { Config } from '../config.js';
import { siteFetchOptions } from '../site/reader.js';
import { safeFetch, type SafeFetchOptions } from '../site/safe-fetch.js';

export const PICTURE_PATH = '/api/features/picture';
export const PICTURE_MAX_BYTES = 5_000_000;
const PICTURE_TIMEOUT_MS = 10_000;
/** SVG can carry script, so it is never among these. */
export const PICTURE_TYPES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);

const keys = new Map<string, Buffer>();

function pictureKey(tokenSecret: string): Buffer {
  let key = keys.get(tokenSecret);
  if (!key) {
    key = Buffer.from(hkdfSync('sha256', tokenSecret, 'emailagent picture v1', 'feature-picture', 32));
    keys.set(tokenSecret, key);
  }
  return key;
}

export function signPicture(tokenSecret: string, url: string): string {
  return createHmac('sha256', pictureKey(tokenSecret)).update(url).digest('base64url');
}

export function pictureSignatureOk(tokenSecret: string, url: string, given: unknown): boolean {
  if (typeof given !== 'string' || given.length === 0) return false;
  const a = Buffer.from(signPicture(tokenSecret, url));
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The same-origin address the browser loads the picture from. */
export function picturePath(tokenSecret: string, url: string): string {
  return `${PICTURE_PATH}?u=${encodeURIComponent(url)}&s=${signPicture(tokenSecret, url)}`;
}

/** A picture that was not passed on: not found, not a picture type we allow, too big, refused. */
export class PictureError extends Error {
  constructor(
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'PictureError';
  }
}

export interface Picture {
  contentType: string;
  body: Buffer;
}

export function pictureFetchOptions(cfg: Config): SafeFetchOptions {
  return siteFetchOptions(cfg, { timeoutMs: PICTURE_TIMEOUT_MS, maxBytes: PICTURE_MAX_BYTES, accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9' });
}

/** Fetches one picture under the site's rules. Throws FetchBlockedError, PictureError or a network Error. */
export async function fetchPicture(cfg: Config, url: string): Promise<Picture> {
  const res = await safeFetch(url, pictureFetchOptions(cfg));
  if (res.status !== 200) throw new PictureError('status', `The website answered ${res.status}`);
  const type = (res.contentType.split(';')[0] ?? '').trim().toLowerCase();
  if (!PICTURE_TYPES.has(type)) throw new PictureError('type', `${type || 'An unknown type'} is not a picture type the app shows`);
  return { contentType: type, body: res.body };
}
