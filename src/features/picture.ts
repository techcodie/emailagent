/**
 * Pictures that "Find features" proposes are shown through the app, never straight from the
 * website: the app's Content-Security-Policy loads pictures from the app only, so content such as
 * a reply can never load a remote picture (which would work as a tracking pixel).
 *
 * Discovery gives the browser /api/features/picture?u=<address>&s=<signature>. The signature is an
 * HMAC of the address with a key derived from TOKEN_SECRET, so the route fetches only addresses
 * that discovery proposed and is never an open proxy. The fetch uses the site's guarded fetcher
 * (allowed hosts only, no private or loopback addresses, every redirect checked again, a timeout,
 * at most 5 MB), and only JPEG, PNG, WebP, GIF and AVIF are passed on, never SVG: the website's
 * label and the file's first bytes must both say so.
 *
 * Pictures already saved on a feature have their own route, /api/features/saved-picture, signed
 * under a second key: a Find features signature does not open a saved picture, nor the reverse.
 */
import { createHmac, hkdfSync, timingSafeEqual } from 'node:crypto';
import type { Config } from '../config.js';
import { siteFetchOptions } from '../site/reader.js';
import { safeFetch, type SafeFetchOptions } from '../site/safe-fetch.js';

export const PICTURE_PATH = '/api/features/picture';
/** Pictures saved on a feature, for anyone who may see Features. */
export const SAVED_PICTURE_PATH = '/api/features/saved-picture';
export const PICTURE_MAX_BYTES = 5_000_000;
const PICTURE_TIMEOUT_MS = 10_000;
/** SVG can carry script, so it is never among these. */
export const PICTURE_TYPES: ReadonlySet<string> = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);

/** "find": a picture Find features proposed (approvers). "saved": a picture saved on a feature (viewers too). */
export type PicturePurpose = 'find' | 'saved';

const PURPOSE_INFO: Record<PicturePurpose, string> = { find: 'feature-picture', saved: 'saved-picture' };
const PURPOSE_PATH: Record<PicturePurpose, string> = { find: PICTURE_PATH, saved: SAVED_PICTURE_PATH };

const keys = new Map<string, Buffer>();

function pictureKey(tokenSecret: string, purpose: PicturePurpose): Buffer {
  const cacheKey = `${purpose}\n${tokenSecret}`;
  let key = keys.get(cacheKey);
  if (!key) {
    key = Buffer.from(hkdfSync('sha256', tokenSecret, 'emailagent picture v1', PURPOSE_INFO[purpose], 32));
    keys.set(cacheKey, key);
  }
  return key;
}

export function signPicture(tokenSecret: string, url: string, purpose: PicturePurpose = 'find'): string {
  return createHmac('sha256', pictureKey(tokenSecret, purpose)).update(url).digest('base64url');
}

export function pictureSignatureOk(tokenSecret: string, url: string, given: unknown, purpose: PicturePurpose = 'find'): boolean {
  if (typeof given !== 'string' || given.length === 0) return false;
  const a = Buffer.from(signPicture(tokenSecret, url, purpose));
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The same-origin address the browser loads the picture from. */
export function picturePath(tokenSecret: string, url: string, purpose: PicturePurpose = 'find'): string {
  return `${PURPOSE_PATH[purpose]}?u=${encodeURIComponent(url)}&s=${signPicture(tokenSecret, url, purpose)}`;
}

/** The same-origin address of a picture saved on a feature. */
export function savedPicturePath(tokenSecret: string, url: string): string {
  return picturePath(tokenSecret, url, 'saved');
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

function startsWith(body: Buffer, offset: number, ascii: string): boolean {
  return body.length >= offset + ascii.length && body.toString('latin1', offset, offset + ascii.length) === ascii;
}

/**
 * The picture type the bytes themselves show (JPEG, PNG, GIF, WebP or AVIF), or null. The label
 * a website sends can be wrong, so an SVG or a page labelled image/png is not passed on.
 */
export function pictureTypeOf(body: Buffer): string | null {
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return 'image/jpeg';
  if (startsWith(body, 0, '\x89PNG\r\n\x1a\n')) return 'image/png';
  if (startsWith(body, 0, 'GIF87a') || startsWith(body, 0, 'GIF89a')) return 'image/gif';
  if (startsWith(body, 0, 'RIFF') && startsWith(body, 8, 'WEBP')) return 'image/webp';
  if (startsWith(body, 4, 'ftyp')) {
    // An ISO box: size, "ftyp", major brand, version, then compatible brands up to its size.
    const end = Math.min(body.readUInt32BE(0), body.length, 256);
    for (let at = 8; at + 4 <= end; at += at === 8 ? 8 : 4) {
      const brand = body.toString('latin1', at, at + 4);
      if (brand === 'avif' || brand === 'avis') return 'image/avif';
    }
  }
  return null;
}

/**
 * At most `parallel` places at once; the rest wait their turn, and past `queueMax` waiting a
 * request is refused. Pictures are held in memory whole (up to 5 MB each).
 */
export class TurnLimiter {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly parallel: number,
    private readonly queueMax: number,
  ) {}

  /** Waits for a place. The function it gives back frees the place; calling it again does nothing. */
  async acquire(): Promise<() => void> {
    if (this.running < this.parallel) {
      this.running++;
    } else {
      if (this.waiting.length >= this.queueMax) throw new PictureError('busy', 'Too many pictures are loading at once');
      // The one that frees its place hands it over, so `running` stays the same.
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    let freed = false;
    return () => {
      if (freed) return;
      freed = true;
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    };
  }

  async run<T>(job: () => Promise<T>): Promise<T> {
    const free = await this.acquire();
    try {
      return await job();
    } finally {
      free();
    }
  }
}

const turns = new TurnLimiter(4, 64);

/** How long an answer may take to reach the browser before the connection is cut. */
export const PICTURE_SEND_MS = 60_000;

/**
 * One of four places for a picture. The route holds it from the fetch until its answer has gone
 * out, so neither a burst of requests for a big picture nor a client that never reads its answers
 * can pile pictures up in memory.
 */
export function pictureTurn(): Promise<() => void> {
  return turns.acquire();
}

/**
 * Fetches one picture under the site's rules. Throws FetchBlockedError, PictureError or a network
 * Error. The answer's type is the one the bytes show, and both it and the website's label must be
 * a picture type the app shows.
 */
export async function fetchPicture(cfg: Config, url: string): Promise<Picture> {
  const res = await safeFetch(url, pictureFetchOptions(cfg));
  if (res.status !== 200) throw new PictureError('status', `The website answered ${res.status}`);
  const type = (res.contentType.split(';')[0] ?? '').trim().toLowerCase();
  if (!PICTURE_TYPES.has(type)) throw new PictureError('type', `${type || 'An unknown type'} is not a picture type the app shows`);
  const actual = pictureTypeOf(res.body);
  if (!actual) throw new PictureError('not_a_picture', `The file labelled ${type} is not a JPEG, PNG, WebP, GIF or AVIF picture`);
  return { contentType: actual, body: res.body };
}
