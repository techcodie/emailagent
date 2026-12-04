/**
 * HTML → PageContent: title, description, headings, the main readable text and the page's images.
 * The text is what facts are quoted from, so it is plain, with whitespace collapsed to single spaces.
 */
import { load, type CheerioAPI } from 'cheerio';
import type { PageContent, PageImage } from '../types.js';

const DEFAULT_MAX_TEXT_CHARS = 60_000;
const MAX_HEADINGS = 30;
const MAX_IMAGES = 12;

/** Parts of a page that are not its own readable content. */
const NOISE =
  'script, style, noscript, template, svg, nav, header, footer, form, iframe, aside, [hidden], [aria-hidden="true"]';

/** Elements that start a new block of text, so their sentences do not run into each other. */
const BLOCK_TAGS = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'button', 'caption', 'center', 'dd', 'details', 'dialog',
  'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'header', 'hgroup', 'hr', 'label', 'legend', 'li', 'main', 'menu', 'nav', 'ol', 'option', 'p', 'pre',
  'search', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
]);

const HIDDEN_STYLE = /display\s*:\s*none|visibility\s*:\s*hidden/i;
const SKIPPED_IMAGE_NAME = /logo|icon|sprite|avatar|favicon|pixel/;
const INVISIBLE_CHARS = /[\u00ad\u200b-\u200d\u2060\ufeff]/g; // soft hyphen, zero-width characters, byte order mark

/** An <img> element's attributes that matter here. */
interface ImgAttributes {
  src: string | undefined;
  dataSrc: string | undefined;
  srcset: string | undefined;
  alt: string | undefined;
  width: string | undefined;
  height: string | undefined;
}

/** Collapses whitespace and drops invisible characters. */
function clean(value: string | undefined): string {
  return (value ?? '').replace(INVISIBLE_CHARS, '').replace(/\s+/g, ' ').trim();
}

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const value of values) {
    const text = clean(value);
    if (text) return text;
  }
  return '';
}

function metaContent($: CheerioAPI, ...keys: string[]): string {
  for (const key of keys) {
    const value = firstNonEmpty($(`meta[property="${key}"]`).attr('content'), $(`meta[name="${key}"]`).attr('content'));
    if (value) return value;
  }
  return '';
}

/**
 * Text of DOM subtrees with a line break around every block element. Walks the tree with an
 * explicit stack, so a deeply nested page cannot overflow the call stack.
 */
function blockText(roots: readonly unknown[]): string {
  const BLOCK_END = Symbol('block end');
  const out: string[] = [];
  const stack: unknown[] = [...roots].reverse();
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === BLOCK_END) {
      out.push('\n');
      continue;
    }
    if (typeof node !== 'object' || node === null || !('type' in node)) continue;
    if (node.type === 'text') {
      if ('data' in node && typeof node.data === 'string') out.push(node.data);
      continue;
    }
    if (node.type === 'comment' || !('children' in node) || !Array.isArray(node.children)) continue;
    const name = 'name' in node && typeof node.name === 'string' ? node.name.toLowerCase() : '';
    if (BLOCK_TAGS.has(name)) {
      out.push('\n');
      stack.push(BLOCK_END);
    }
    const children: unknown[] = node.children;
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return out.join('');
}

/** Cuts the text to `max` characters, at a word boundary when one is close. */
function limitText(text: string, max: number): { text: string; truncated: boolean } {
  if (text.length <= max) return { text, truncated: false };
  let cut = text.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  if (lastSpace > max * 0.8) cut = cut.slice(0, lastSpace);
  // Never end on half of a surrogate pair.
  if (/[\ud800-\udbff]$/.test(cut)) cut = cut.slice(0, -1);
  return { text: cut.trimEnd(), truncated: true };
}

/**
 * The largest candidate of a srcset ("a.png 480w, b.png 1200w" or "a.png 1x, b.png 2x").
 * As in the HTML spec, a URL is a run of non-space characters, so commas inside it are kept.
 */
function largestFromSrcset(srcset: string | undefined): string | undefined {
  let rest = srcset ?? '';
  let best: { url: string; size: number } | undefined;
  for (;;) {
    rest = rest.replace(/^[\s,]+/, '');
    const match = /^\S+/.exec(rest);
    if (!match) break;
    let url = match[0];
    rest = rest.slice(url.length);
    let descriptor = '';
    if (url.endsWith(',')) {
      url = url.replace(/,+$/, '');
    } else {
      const comma = rest.indexOf(',');
      descriptor = (comma === -1 ? rest : rest.slice(0, comma)).trim();
      rest = comma === -1 ? '' : rest.slice(comma + 1);
    }
    const size = /^(\d+(?:\.\d+)?)[wx]$/i.exec(descriptor);
    const value = size ? Number(size[1]) : 1;
    if (url && (!best || value > best.size)) best = { url, size: value };
  }
  return best?.url;
}

function isTiny(dimension: string | undefined): boolean {
  if (dimension === undefined) return false;
  const n = Number.parseFloat(dimension);
  return Number.isFinite(n) && n <= 2;
}

function isDataUrl(value: string): boolean {
  return /^\s*data:/i.test(value);
}

/** Absolute http(s) URL of an image worth listing, or null for data URLs, SVGs, logos, icons and the like. */
function usableImageUrl(raw: string | undefined, base: URL): string | null {
  const value = (raw ?? '').trim();
  if (!value || isDataUrl(value)) return null;
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  let path = url.pathname.toLowerCase();
  try {
    path = decodeURIComponent(path);
  } catch {
    // keep the encoded path
  }
  if (path.endsWith('.svg') || SKIPPED_IMAGE_NAME.test(path)) return null;
  url.hash = '';
  return url.href;
}

/** og:image first, then the <img> elements in page order; deduplicated, at most 12. */
function collectImages(og: { url: string; alt: string }, imgs: readonly ImgAttributes[], base: URL): PageImage[] {
  const images: PageImage[] = [];
  const seen = new Set<string>();
  const add = (raw: string | undefined, alt: string | undefined, source: PageImage['source']): void => {
    if (images.length >= MAX_IMAGES) return;
    const url = usableImageUrl(raw, base);
    if (url === null || seen.has(url)) return;
    seen.add(url);
    images.push({ url, alt: clean(alt), source });
  };
  if (og.url) add(og.url, og.alt, 'og');
  for (const img of imgs) {
    if (isTiny(img.width) || isTiny(img.height)) continue; // tracking pixels
    const src = [img.src, img.dataSrc, largestFromSrcset(img.srcset)].find(
      (candidate) => candidate !== undefined && candidate.trim() !== '' && !isDataUrl(candidate),
    );
    add(src, img.alt, 'img');
  }
  return images;
}

/**
 * Reads a page. `pageUrl` makes relative image addresses absolute; it is also returned as
 * `url` and `finalUrl` (readPage sets `url` to the address it was asked for).
 */
export function extractPage(html: string, pageUrl: string, opts?: { maxTextChars?: number }): PageContent {
  const maxTextChars = opts?.maxTextChars ?? DEFAULT_MAX_TEXT_CHARS;
  if (!Number.isInteger(maxTextChars) || maxTextChars < 1) {
    throw new RangeError('maxTextChars must be a whole number above 0');
  }
  let base: URL;
  try {
    base = new URL(pageUrl);
  } catch {
    throw new TypeError('pageUrl must be an absolute address');
  }

  const $ = load(typeof html === 'string' ? html : '');
  const title = firstNonEmpty(metaContent($, 'og:title'), $('title').first().text(), $('h1').first().text());
  const description = firstNonEmpty(metaContent($, 'description'), metaContent($, 'og:description'));
  const lang = clean($('html').attr('lang')) || null;
  const og = {
    url: metaContent($, 'og:image', 'og:image:url', 'og:image:secure_url'),
    alt: metaContent($, 'og:image:alt'),
  };

  $(NOISE).remove();
  $('[style]')
    .filter((_, el) => HIDDEN_STYLE.test($(el).attr('style') ?? ''))
    .remove();

  const main =
    [$('main'), $('article'), $('[role="main"]')].find((found) => found.length > 0)?.first() ?? $('body').first();
  const headings = main
    .find('h1, h2, h3')
    .toArray()
    .map((el) => clean($(el).text()))
    .filter((heading) => heading !== '')
    .slice(0, MAX_HEADINGS);
  const imgs = main
    .find('img')
    .toArray()
    .map((el): ImgAttributes => {
      const img = $(el);
      return {
        src: img.attr('src'),
        dataSrc: img.attr('data-src'),
        srcset: img.attr('srcset'),
        alt: img.attr('alt'),
        width: img.attr('width'),
        height: img.attr('height'),
      };
    });
  const images = collectImages(og, imgs, base);
  const { text, truncated } = limitText(clean(blockText(main.toArray())), maxTextChars);

  return { url: pageUrl, finalUrl: pageUrl, title, description, headings, text, images, lang, truncated };
}
