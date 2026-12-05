/**
 * Reads our own pages and checks image files, always through safeFetch with the site's allow list.
 */
import { TextDecoder } from 'node:util';
import type { Config } from '../config.js';
import type { PageContent } from '../types.js';
import { log } from '../util/log.js';
import { urlAllowed } from '../util/urls.js';
import { extractPage } from './extract.js';
import { FetchBlockedError, safeFetch, type SafeFetchOptions, type SafeFetchResult } from './safe-fetch.js';

const HTML_TYPES = new Set(['text/html', 'application/xhtml+xml']);
const EMAIL_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif']);
/** Formats that some Outlook versions do not show. */
const OUTLOOK_UNSAFE_TYPES: Record<string, string> = {
  'image/webp': 'WebP',
  'image/avif': 'AVIF',
  'image/svg+xml': 'SVG',
};

/** The site's guarded fetch rules: its allow list, and private addresses only when ALLOW_PRIVATE_FETCH is on. */
export function siteFetchOptions(cfg: Config, extra: Partial<SafeFetchOptions> = {}): SafeFetchOptions {
  return {
    allowedHosts: cfg.site.allowedHosts,
    allowPrivate: cfg.site.allowPrivateFetch,
    requireHttps: !cfg.site.allowPrivateFetch,
    ...extra,
  };
}

/** "text/HTML; charset=UTF-8" → "text/html". */
function mimeType(contentType: string): string {
  return (contentType.split(';')[0] ?? '').trim().toLowerCase();
}

function charsetParam(contentType: string): string | null {
  const match = /;\s*charset\s*=\s*["']?([^"';\s]+)/i.exec(contentType);
  return match?.[1] ?? null;
}

/** The charset named by <meta charset> or <meta http-equiv="Content-Type"> near the top of the page. */
function metaCharset(body: Buffer): string | null {
  const head = body.subarray(0, 4096).toString('latin1');
  const match = /<meta\b[^>]*?charset\s*=\s*["']?\s*([a-zA-Z0-9_:.-]+)/i.exec(head);
  return match?.[1] ?? null;
}

function decoderFor(label: string | null): TextDecoder | null {
  if (!label) return null;
  try {
    return new TextDecoder(label);
  } catch {
    return null; // unknown charset name
  }
}

/** Decodes HTML bytes: byte order mark, then the HTTP charset, then <meta charset>, else UTF-8. */
function decodeHtml(body: Buffer, contentType: string): string {
  if (body.length >= 3 && body[0] === 0xef && body[1] === 0xbb && body[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(body);
  }
  if (body.length >= 2 && body[0] === 0xfe && body[1] === 0xff) return new TextDecoder('utf-16be').decode(body);
  if (body.length >= 2 && body[0] === 0xff && body[1] === 0xfe) return new TextDecoder('utf-16le').decode(body);
  const fromMeta = metaCharset(body);
  // A page whose <meta> could be read as ASCII cannot really be UTF-16.
  const meta = fromMeta && /^utf-?16/i.test(fromMeta) ? 'utf-8' : fromMeta;
  const decoder = decoderFor(charsetParam(contentType)) ?? decoderFor(meta) ?? new TextDecoder('utf-8');
  return decoder.decode(body);
}

/**
 * Fetches one page of our own site and extracts its content. HTML only, status 200 only.
 * Throws FetchBlockedError when the address is refused, Error for anything else.
 */
export async function readPage(url: string, cfg: Config): Promise<PageContent> {
  const res = await safeFetch(url, siteFetchOptions(cfg, { accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1' }));
  if (res.status !== 200) {
    throw new Error(`${res.finalUrl} answered with HTTP ${res.status}; a feature page must answer 200`);
  }
  const type = mimeType(res.contentType);
  if (!HTML_TYPES.has(type)) {
    throw new Error(`${res.finalUrl} is not an HTML page (content type "${type || 'none'}")`);
  }
  const page = extractPage(decodeHtml(res.body, res.contentType), res.finalUrl);
  log.debug('page read', { url: res.finalUrl, bytes: res.body.length, chars: page.text.length, truncated: page.truncated });
  return { ...page, url };
}

/** The image type the bytes themselves show, or null when unknown. */
function sniffImageType(body: Buffer): string | null {
  const ascii = (start: number, end: number): string => body.subarray(start, end).toString('latin1');
  if (body.length >= 8 && body.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) return 'image/jpeg';
  if (ascii(0, 4) === 'GIF8') return 'image/gif';
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp';
  if (ascii(4, 8) === 'ftyp' && /^avi[fs]$/.test(ascii(8, 12))) return 'image/avif';
  if (/^\s*(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<svg[\s>]/i.test(ascii(0, 512))) return 'image/svg+xml';
  return null;
}

type ImageCheck = { ok: boolean; bytes: number | null; contentType: string | null; problem: string | null };

function imageProblem(problem: string, bytes: number | null = null, contentType: string | null = null): ImageCheck {
  return { ok: false, bytes, contentType, problem };
}

/**
 * Checks that an image may go into an email: https (unless ALLOW_PRIVATE_FETCH) on an allowed host,
 * PNG, JPEG or GIF, and no larger than MAX_IMAGE_BYTES. Never throws; problems are returned.
 */
export async function checkImage(url: string, cfg: Config): Promise<ImageCheck> {
  const requireHttps = !cfg.site.allowPrivateFetch;
  if (!urlAllowed(url, cfg.site.allowedHosts, { requireHttps })) {
    return imageProblem(`The image must be ${requireHttps ? 'an https' : 'an http(s)'} address on an allowed host`);
  }
  const maxBytes = cfg.rules.maxImageBytes;
  let res: SafeFetchResult;
  try {
    res = await safeFetch(url, siteFetchOptions(cfg, { maxBytes, accept: 'image/png,image/jpeg,image/gif;q=0.9,*/*;q=0.1' }));
  } catch (err) {
    if (err instanceof FetchBlockedError && err.reason === 'too_big') {
      return imageProblem(`The image is larger than ${maxBytes} bytes (MAX_IMAGE_BYTES)`);
    }
    return imageProblem(`The image could not be fetched: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (res.status !== 200) return imageProblem(`The image address answered with HTTP ${res.status}`);
  const bytes = res.body.length;
  const declared = mimeType(res.contentType);
  const type = sniffImageType(res.body) ?? (declared || null);
  if (bytes === 0) return imageProblem('The image file is empty', 0, type);
  if (type !== null && EMAIL_IMAGE_TYPES.has(type)) return { ok: true, bytes, contentType: type, problem: null };
  const unsafe = type === null ? undefined : OUTLOOK_UNSAFE_TYPES[type];
  if (unsafe) {
    return imageProblem(`${unsafe} images do not show in some Outlook versions; use PNG, JPEG or GIF`, bytes, type);
  }
  return imageProblem(`Not a PNG, JPEG or GIF image (content type "${type ?? 'unknown'}")`, bytes, type);
}
