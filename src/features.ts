/**
 * The feature register (features.yaml): loading and checking it, which images may appear in
 * emails, which feature goes next, and finding pages on our sitemap that are not listed yet.
 */
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { load } from 'cheerio';
import { parseDocument } from 'yaml';
import type { Config, SegmentDef } from './config.js';
import { safeFetch } from './site/safe-fetch.js';
import type { Feature, FeatureHistory, FeatureImage, FeatureStatus } from './types.js';
import { log } from './util/log.js';
import { parseHttpUrl, urlAllowed } from './util/urls.js';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const STATUSES: readonly FeatureStatus[] = ['live', 'beta', 'hidden'];
const LICENSES: ReadonlyArray<FeatureImage['license']> = ['owned', 'licensed'];
const FEATURE_FIELDS = new Set(['id', 'name', 'url', 'status', 'audience', 'priority', 'angle_hint', 'images', 'notes']);
const IMAGE_FIELDS = new Set(['id', 'url', 'alt', 'owner', 'license', 'shows_people', 'people_release', 'ai_made', 'bytes']);
const MAX_ALT_CHARS = 125;

// ---------------------------------------------------------------------------
// Parsing and checking features.yaml
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** A trimmed non-empty string, or null. */
function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function pageUrlAllowed(url: string, cfg: Config): boolean {
  return urlAllowed(url, cfg.site.allowedHosts, { requireHttps: !cfg.site.allowPrivateFetch });
}

function urlRule(cfg: Config): string {
  const scheme = cfg.site.allowPrivateFetch ? 'an http(s)' : 'an https';
  return `${scheme} address on an allowed host (${cfg.site.allowedHosts.join(', ')})`;
}

function readYaml(yamlText: string, problems: string[]): unknown {
  const doc = parseDocument(yamlText, { prettyErrors: true, uniqueKeys: true });
  if (doc.errors.length > 0) {
    for (const err of doc.errors.slice(0, 5)) {
      problems.push(`features.yaml is not valid YAML: ${err.message.split('\n')[0] ?? err.message}`);
    }
    return undefined;
  }
  try {
    const value: unknown = doc.toJS({ maxAliasCount: 50 });
    return value;
  } catch (err) {
    problems.push(`features.yaml could not be read: ${errorMessage(err)}`);
    return undefined;
  }
}

function parseBoolean(raw: Record<string, unknown>, key: string, fallback: boolean | null, add: (msg: string) => void): boolean {
  const value = raw[key];
  if (value === undefined || value === null) {
    if (fallback === null) add(`${key} must be set to true or false`);
    return fallback ?? false;
  }
  if (typeof value !== 'boolean') {
    add(`${key} must be true or false`);
    return false;
  }
  return value;
}

function parseImage(
  raw: unknown,
  index: number,
  cfg: Config,
  seenIds: Set<string>,
  addFeatureProblem: (msg: string) => void,
): FeatureImage | null {
  const rawId = isRecord(raw) ? text(raw.id) : null;
  const label = rawId ? `image "${rawId}"` : `image #${index + 1}`;
  let failed = false;
  const add = (msg: string): void => {
    failed = true;
    addFeatureProblem(`${label}: ${msg}`);
  };
  if (!isRecord(raw)) {
    add('must be a map of fields (id, url, alt, owner, license, …)');
    return null;
  }
  for (const key of Object.keys(raw)) if (!IMAGE_FIELDS.has(key)) add(`unknown field "${key}"`);

  const id = rawId ?? '';
  if (!id) add('id is required');
  else if (!ID_RE.test(id)) add('id must use only a-z, 0-9 and "-"');
  else if (seenIds.has(id)) add('id is used twice in this feature');
  else seenIds.add(id);

  const url = text(raw.url) ?? '';
  if (!url) add('url is required');
  else if (!pageUrlAllowed(url, cfg)) add(`url must be ${urlRule(cfg)}`);

  const alt = text(raw.alt) ?? '';
  if (!alt) add('alt is required');
  else if (alt.length > MAX_ALT_CHARS) add(`alt must be at most ${MAX_ALT_CHARS} characters`);

  const owner = text(raw.owner) ?? '';
  if (!owner) add('owner is required (who owns the image)');

  const license = LICENSES.find((l) => l === raw.license);
  if (!license) add('license must be owned or licensed');

  const showsPeople = parseBoolean(raw, 'shows_people', null, add);
  const peopleRelease = parseBoolean(raw, 'people_release', false, add);
  const aiMade = parseBoolean(raw, 'ai_made', null, add);

  let bytes: number | null = null;
  if (raw.bytes !== undefined && raw.bytes !== null) {
    if (typeof raw.bytes === 'number' && Number.isInteger(raw.bytes) && raw.bytes > 0) bytes = raw.bytes;
    else add('bytes must be a whole number above 0');
  }

  if (failed || !license) return null;
  return { id, url, alt, owner, license, showsPeople, peopleRelease, aiMade, bytes };
}

function parseAudience(value: unknown, cfg: Config, add: (msg: string) => void): string[] {
  const items = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(items) || items.length === 0) {
    add(`audience must list segment ids (${cfg.segments.map((s) => s.id).join(', ')})`);
    return [];
  }
  const audience: string[] = [];
  for (const item of items) {
    const id = text(item);
    if (!id || !cfg.segments.some((s) => s.id === id)) {
      add(`audience has "${String(item)}", which is not a segment id (${cfg.segments.map((s) => s.id).join(', ')})`);
    } else if (!audience.includes(id)) {
      audience.push(id);
    }
  }
  return audience;
}

function parseFeature(raw: unknown, index: number, cfg: Config, seenIds: Set<string>, problems: string[]): Feature | null {
  const rawId = isRecord(raw) ? text(raw.id) : null;
  const label = rawId ? `Feature "${rawId}"` : `Feature #${index + 1}`;
  const before = problems.length;
  const add = (msg: string): void => {
    problems.push(`${label}: ${msg}`);
  };
  if (!isRecord(raw)) {
    add('must be a map of fields (id, name, url, status, audience, …)');
    return null;
  }
  for (const key of Object.keys(raw)) if (!FEATURE_FIELDS.has(key)) add(`unknown field "${key}"`);

  const id = rawId ?? '';
  if (!id) add('id is required');
  else if (!ID_RE.test(id)) add('id must use only a-z, 0-9 and "-" (at most 64 characters)');
  else if (seenIds.has(id)) add('id is used by another feature');
  else seenIds.add(id);

  const name = text(raw.name) ?? '';
  if (!name) add('name is required');

  const url = text(raw.url) ?? '';
  if (!url) add('url is required');
  else if (!pageUrlAllowed(url, cfg)) add(`url must be ${urlRule(cfg)}`);

  const status = STATUSES.find((s) => s === raw.status);
  if (!status) add('status must be live, beta or hidden');

  const audience = parseAudience(raw.audience, cfg, add);

  let priority = 1;
  if (raw.priority !== undefined && raw.priority !== null) {
    if (typeof raw.priority === 'number' && Number.isInteger(raw.priority) && raw.priority >= 1 && raw.priority <= 3) {
      priority = raw.priority;
    } else {
      add('priority must be 1, 2 or 3');
    }
  }

  let angleHint: string | null = null;
  if (raw.angle_hint !== undefined && raw.angle_hint !== null) {
    if (typeof raw.angle_hint === 'string') angleHint = text(raw.angle_hint);
    else add('angle_hint must be text');
  }

  const images: FeatureImage[] = [];
  if (raw.images !== undefined && raw.images !== null) {
    if (!Array.isArray(raw.images)) {
      add('images must be a list');
    } else {
      const seenImageIds = new Set<string>();
      raw.images.forEach((item: unknown, i: number) => {
        const image = parseImage(item, i, cfg, seenImageIds, add);
        if (image) images.push(image);
      });
    }
  }

  if (problems.length > before || !status) return null;
  return { id, name, url, status, audience, priority, angleHint, images };
}

/**
 * Parses and checks features.yaml. Never throws: every problem is listed (each naming its
 * feature), and `features` holds only the features that passed every check.
 */
export function parseFeatures(yamlText: string, cfg: Config): { features: Feature[]; problems: string[] } {
  const problems: string[] = [];
  const features: Feature[] = [];
  try {
    if (typeof yamlText !== 'string') {
      problems.push('features.yaml must be text');
      return { features, problems };
    }
    const root = readYaml(yamlText, problems);
    if (problems.length > 0) return { features, problems };
    if (!isRecord(root) || !('features' in root)) {
      problems.push('features.yaml must start with a "features:" list');
      return { features, problems };
    }
    const list = root.features ?? [];
    if (!Array.isArray(list)) {
      problems.push('"features" must be a list');
      return { features, problems };
    }
    const seenIds = new Set<string>();
    list.forEach((item: unknown, index: number) => {
      const feature = parseFeature(item, index, cfg, seenIds, problems);
      if (feature) features.push(feature);
    });
  } catch (err) {
    problems.push(`features.yaml could not be checked: ${errorMessage(err)}`);
  }
  return { features, problems };
}

/** Reads cfg.site.featuresFile. Throws an Error listing every problem. */
export function loadFeatures(cfg: Config): Feature[] {
  const path = cfg.site.featuresFile;
  let yamlText: string;
  try {
    yamlText = readFileSync(path, 'utf8');
  } catch (err) {
    const missing = isRecord(err) && err.code === 'ENOENT';
    throw new Error(
      missing
        ? `The features file ${path} does not exist. Copy config/features.example.yaml there and edit it.`
        : `The features file ${path} could not be read: ${errorMessage(err)}`,
    );
  }
  const { features, problems } = parseFeatures(yamlText, cfg);
  if (problems.length > 0) {
    throw new Error(`The features file ${path} has ${problems.length} problem(s):\n- ${problems.join('\n- ')}`);
  }
  return features;
}

/** Images that may appear in an email: owned or licensed, not AI-made, and people only with a release. */
export function eligibleImages(feature: Feature): FeatureImage[] {
  return feature.images.filter(
    (image) =>
      (image.license === 'owned' || image.license === 'licensed') &&
      !image.aiMade &&
      (!image.showsPeople || image.peopleRelease),
  );
}

// ---------------------------------------------------------------------------
// Choosing the next feature
// ---------------------------------------------------------------------------

export interface FeaturePick {
  feature: Feature;
  segment: string;
  reason: string;
}

const WEEK_MS = 7 * 86_400_000;
/** "Never sent" counts as this many weeks, so it beats any real gap while priority still matters. */
const NEVER_SENT_WEEKS = 1_000_000;

/** Segments in the order to try: the preferred one, then the ones after lastSegment, lastSegment last. */
function segmentOrder(segments: readonly SegmentDef[], lastSegment: string | null, preferSegment?: string): SegmentDef[] {
  const lastIndex = lastSegment === null ? -1 : segments.findIndex((s) => s.id === lastSegment);
  const start = lastIndex === -1 ? 0 : (lastIndex + 1) % Math.max(segments.length, 1);
  const rotated = [...segments.slice(start), ...segments.slice(0, start)];
  const preferred = preferSegment === undefined ? undefined : rotated.find((s) => s.id === preferSegment);
  return preferred ? [preferred, ...rotated.filter((s) => s !== preferred)] : rotated;
}

/** Latest send time (ms) for each feature and segment. Unreadable dates are ignored. */
function lastSentTimes(history: readonly FeatureHistory[]): Map<string, number> {
  const times = new Map<string, number>();
  for (const h of history) {
    const at = Date.parse(h.at);
    if (!Number.isFinite(at)) continue;
    const key = `${h.featureId}\u0000${h.segment}`;
    times.set(key, Math.max(at, times.get(key) ?? -Infinity));
  }
  return times;
}

/**
 * When `featureId` last went to `segmentId`, if that was less than `repeatGapWeeks` before `now`;
 * null when it never went there or the gap has passed.
 */
export function recentSend(
  history: readonly FeatureHistory[],
  featureId: string,
  segmentId: string,
  now: Date,
  repeatGapWeeks: number,
): Date | null {
  const last = lastSentTimes(history).get(`${featureId}\u0000${segmentId}`);
  if (last === undefined) return null;
  return (now.getTime() - last) / WEEK_MS < repeatGapWeeks ? new Date(last) : null;
}

/** Why a feature cannot be emailed at all (plan 2, step 1), or null when it can. */
export function unsendableReason(feature: Feature): string | null {
  if (feature.status !== 'live') return `"${feature.name}" is ${feature.status}; only live features are emailed.`;
  if (parseHttpUrl(feature.url) === null) return `"${feature.name}" has no public page address.`;
  if (eligibleImages(feature).length === 0) {
    return `"${feature.name}" has no approved image (owned or licensed, not AI-made, and people only with a signed release). Add one to the features file first.`;
  }
  return null;
}

function describeSegment(segments: readonly SegmentDef[], id: string | null | undefined): string {
  return segments.find((s) => s.id === id)?.label ?? String(id);
}

/**
 * Picks the feature for the next email (the pick rule in docs/ARCHITECTURE.md). Deterministic:
 * the same inputs always give the same pick. Returns null when no live feature can be sent.
 * Feature URLs were checked against the allowed hosts when features.yaml was loaded.
 */
export function pickNext(
  features: readonly Feature[],
  history: readonly FeatureHistory[],
  segments: readonly SegmentDef[],
  opts: { now: Date; repeatGapWeeks: number; lastSegment: string | null; preferSegment?: string },
): FeaturePick | null {
  const now = opts.now.getTime();
  if (!Number.isFinite(now)) throw new RangeError('now must be a valid date');
  if (!Number.isFinite(opts.repeatGapWeeks) || opts.repeatGapWeeks < 0) {
    throw new RangeError('repeatGapWeeks must be 0 or more');
  }
  const sent = lastSentTimes(history);
  const order = segmentOrder(segments, opts.lastSegment, opts.preferSegment);

  for (const [position, segment] of order.entries()) {
    let best: { feature: Feature; score: number; weeks: number | null } | null = null;
    let candidates = 0;
    for (const feature of features) {
      if (unsendableReason(feature) !== null || !feature.audience.includes(segment.id)) continue;
      const last = sent.get(`${feature.id}\u0000${segment.id}`);
      const weeks = last === undefined ? null : Math.max(0, (now - last) / WEEK_MS);
      if (weeks !== null && weeks < opts.repeatGapWeeks) continue;
      candidates++;
      const score = feature.priority * (weeks ?? NEVER_SENT_WEEKS);
      if (best === null || score > best.score) best = { feature, score, weeks };
    }
    if (best === null) continue;

    const sentNote =
      best.weeks === null ? 'it has never been sent to this group' : `it last went to this group ${Math.floor(best.weeks)} weeks ago`;
    let why = '';
    if (position > 0) why = `; ${describeSegment(segments, order[0]?.id)} had no feature ready`;
    else if (opts.preferSegment === segment.id) why = '; this group was asked for';
    else if (opts.lastSegment && opts.lastSegment !== segment.id) why = `; the last email went to ${describeSegment(segments, opts.lastSegment)}`;
    const reason =
      `"${best.feature.name}" for ${segment.label}: ${sentNote}, priority ${best.feature.priority}, ` +
      `the highest score of ${candidates} live feature${candidates === 1 ? '' : 's'} for this group${why}.`;
    return { feature: best.feature, segment: segment.id, reason };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Sitemap discovery
// ---------------------------------------------------------------------------

const MAX_SITEMAP_URLS = 500;
const MAX_CHILD_SITEMAPS = 20;
const MAX_SITEMAP_BYTES = 3_000_000;

/** Same page, ignoring the scheme, a trailing slash and the #fragment. */
function pageKey(value: string): string | null {
  const url = parseHttpUrl(value);
  if (!url) return null;
  const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
  return `${url.host}${path}${url.search}`;
}

async function readSitemap(url: string, cfg: Config): Promise<{ sitemaps: string[]; pages: string[] }> {
  const res = await safeFetch(url, {
    allowedHosts: cfg.site.allowedHosts,
    allowPrivate: cfg.site.allowPrivateFetch,
    requireHttps: !cfg.site.allowPrivateFetch,
    maxBytes: MAX_SITEMAP_BYTES,
    accept: 'application/xml,text/xml;q=0.9,*/*;q=0.1',
  });
  if (res.status !== 200) throw new Error(`${res.finalUrl} answered with HTTP ${res.status}`);
  // A .xml.gz file arrives gzipped without Content-Encoding.
  const gzipped = res.body.length > 2 && res.body[0] === 0x1f && res.body[1] === 0x8b;
  const xml = (gzipped ? gunzipSync(res.body, { maxOutputLength: MAX_SITEMAP_BYTES }) : res.body).toString('utf8');
  const $ = load(xml, { xml: true });
  const locs = (selector: string): string[] =>
    $(selector)
      .toArray()
      .map((el) => $(el).text().trim())
      .filter((loc) => loc !== '')
      .flatMap((loc) => {
        try {
          return [new URL(loc, res.finalUrl).href];
        } catch {
          return [];
        }
      });
  const sitemaps = locs('sitemapindex > sitemap > loc');
  const pages = locs('urlset > url > loc');
  return { sitemaps, pages: sitemaps.length === 0 && pages.length === 0 ? locs('loc') : pages };
}

/**
 * Reads <site origin>/sitemap.xml (a sitemap index is followed one level deep, at most 500 page
 * addresses) and returns the pages on allowed hosts that no feature uses yet.
 */
export async function discoverFromSitemap(
  cfg: Config,
  known: readonly Feature[],
): Promise<Array<{ url: string; title: string | null }>> {
  const site = parseHttpUrl(cfg.site.url);
  if (!site) throw new Error('SITE_URL is not set to an http(s) address');
  const allowed = (url: string): boolean => urlAllowed(url, cfg.site.allowedHosts, { requireHttps: !cfg.site.allowPrivateFetch });

  const top = await readSitemap(new URL('/sitemap.xml', site.origin).href, cfg);
  const pages = top.pages.slice(0, MAX_SITEMAP_URLS);
  for (const child of top.sitemaps.slice(0, MAX_CHILD_SITEMAPS)) {
    if (pages.length >= MAX_SITEMAP_URLS) break;
    if (!allowed(child)) continue;
    try {
      // Only as many as still fit, so a huge child sitemap never builds a huge list.
      pages.push(...(await readSitemap(child, cfg)).pages.slice(0, MAX_SITEMAP_URLS - pages.length));
    } catch (err) {
      log.warn('sitemap skipped', { url: child, error: errorMessage(err) });
    }
  }

  const knownKeys = new Set(known.map((f) => pageKey(f.url)));
  const seen = new Set<string>();
  const found: Array<{ url: string; title: string | null }> = [];
  for (const url of pages) {
    const key = pageKey(url);
    if (key === null || !allowed(url) || knownKeys.has(key) || seen.has(key)) continue;
    seen.add(key);
    found.push({ url, title: null });
  }
  log.info('sitemap read', { pages: pages.length, newPages: found.length });
  return found;
}
