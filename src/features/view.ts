/**
 * Features as the app shows them, and saving what a person typed. An image reaches an email only
 * when a person confirmed the company owns or licensed it, it is not AI-made, and anyone shown in
 * it signed a release; the card says in plain words what is missing.
 */
import { createHash } from 'node:crypto';
import type { FeatureImageInput, FeatureImageView, FeatureInput, FeatureView } from '../api/contract.js';
import type { Config } from '../config.js';
import { getFeatureRecord, listFeatureRecords, saveFeature, type FeatureImageRecord, type FeatureRecord, type FeatureSource } from '../db/features-repo.js';
import type { Store } from '../db/store.js';
import { escapeHtml } from '../email/render.js';
import { ApiHttpError } from '../web/api/context.js';
import { savedPicturePath } from './picture.js';

/** Demo pictures are the app's own files; any other saved picture is shown at its signed address. */
export function imagePreview(tokenSecret: string, url: string): string {
  return url.startsWith('/demo/') ? url : savedPicturePath(tokenSecret, url);
}

/** Every picture address saved on a feature, whatever its state. */
export function savedPictureUrls(store: Store): Set<string> {
  const urls = new Set<string>();
  for (const record of listFeatureRecords(store)) for (const img of record.images) urls.add(img.url);
  return urls;
}

const HTML_UNESCAPES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x27;': "'" };

/**
 * For the email preview inside the app only, never for what is sent: each picture saved on a
 * feature gets its signed same-origin address. Other remote pictures keep theirs and stay blocked
 * by the preview's policy.
 */
export function previewPictures(html: string, tokenSecret: string, saved: ReadonlySet<string>): string {
  if (saved.size === 0) return html;
  return html.replace(/(<img\b[^>]*?\ssrc=")([^"]*)(")/gi, (whole, before: string, raw: string, after: string) => {
    const url = raw.replace(/&(?:amp|lt|gt|quot|#39|#x27);/g, (ent) => HTML_UNESCAPES[ent] ?? ent);
    if (url.startsWith('/') || !saved.has(url)) return whole;
    return `${before}${escapeHtml(savedPicturePath(tokenSecret, url))}${after}`;
  });
}

export function imageView(img: FeatureImageRecord, tokenSecret: string): FeatureImageView {
  const rights = img.confirmed && img.license ? img.license : 'unconfirmed';
  let problem: string | null = null;
  if (rights === 'unconfirmed') problem = 'Confirm the company owns this image or has a licence for it.';
  else if (img.aiMade) problem = 'Images made by AI are never used in emails.';
  else if (img.showsPeople && !img.peopleRelease) problem = 'It shows people. Everyone shown must have signed a release.';
  return {
    id: img.id,
    url: img.url,
    preview: imagePreview(tokenSecret, img.url),
    alt: img.alt,
    owner: img.owner,
    rights,
    showsPeople: img.showsPeople,
    peopleRelease: img.peopleRelease,
    aiMade: img.aiMade,
    usable: problem === null,
    problem,
  };
}

function lastSentMap(store: Store): Map<string, { at: string; segment: string }> {
  const map = new Map<string, { at: string; segment: string }>();
  for (const h of store.lastFeatured()) {
    const known = map.get(h.featureId);
    if (!known || known.at < h.at) map.set(h.featureId, { at: h.at, segment: h.segment });
  }
  return map;
}

export function featureView(record: FeatureRecord, tokenSecret: string, last?: { at: string; segment: string }): FeatureView {
  const images = record.images.map((img) => imageView(img, tokenSecret));
  const live = record.status === 'live';
  let notReadyReason: string | null = null;
  if (!live) notReadyReason = 'Switched off. Turn on "Live" when this feature is ready to show customers.';
  else if (!record.url) notReadyReason = 'Add the page on your website that shows this feature.';
  else if (!images.some((i) => i.usable)) notReadyReason = images.length === 0 ? 'Add a picture of this feature.' : 'No picture can be used yet. See the note on each picture.';
  const priority = record.priority === 2 || record.priority === 3 ? record.priority : 1;
  return {
    id: record.id,
    name: record.name,
    url: record.url,
    description: record.angleHint,
    live,
    audience: record.audience,
    priority,
    images,
    lastSentAt: last?.at ?? null,
    lastSentSegment: last?.segment ?? null,
    ready: notReadyReason === null,
    notReadyReason,
    source: record.source,
  };
}

export function listFeatureViews(store: Store, tokenSecret: string): FeatureView[] {
  const last = lastSentMap(store);
  return listFeatureRecords(store).map((r) => featureView(r, tokenSecret, last.get(r.id)));
}

export function featureViewById(store: Store, tokenSecret: string, id: string): FeatureView | null {
  const record = getFeatureRecord(store, id);
  return record ? featureView(record, tokenSecret, lastSentMap(store).get(id)) : null;
}

/** "Fabric Library (new)" → "fabric-library-new", unique among existing ids. */
export function featureIdFrom(name: string, store: Store): string {
  const base =
    name
      .toLowerCase()
      .replace(/&/g, ' and ')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'feature';
  let id = base;
  for (let n = 2; getFeatureRecord(store, id); n += 1) id = `${base}-${n}`;
  return id;
}

/** Pages and pictures must be on the company's own website (https). */
export function siteUrlProblem(cfg: Config, raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'This is not a web address.';
  }
  if (url.protocol !== 'https:' && !(cfg.site.allowPrivateFetch && url.protocol === 'http:')) return 'Use an https address.';
  const host = url.hostname.toLowerCase();
  const allowed = cfg.site.allowedHosts.some((h) => (h.startsWith('*.') ? host.endsWith(h.slice(1)) : host === h.toLowerCase()));
  return allowed ? null : 'Use a page on your own website.';
}

export function imageIdFor(url: string): string {
  return `img-${createHash('sha256').update(url).digest('hex').slice(0, 10)}`;
}

function imageRecord(cfg: Config, img: FeatureImageInput, index: number, fields: Record<string, string>): FeatureImageRecord {
  const problem = img.url.startsWith('/demo/') ? null : siteUrlProblem(cfg, img.url);
  if (problem) fields[`images.${index}.url`] = problem;
  return {
    id: img.id ?? imageIdFor(img.url),
    url: img.url,
    alt: img.alt.trim(),
    owner: img.owner.trim() || 'Our team',
    license: img.rights === 'unconfirmed' ? null : img.rights,
    confirmed: img.rights !== 'unconfirmed',
    showsPeople: img.showsPeople,
    peopleRelease: img.peopleRelease,
    aiMade: img.aiMade,
    bytes: null,
  };
}

/** Creates (no id) or updates a feature from the app's form. */
export function saveFeatureInput(store: Store, cfg: Config, input: FeatureInput, actor: string, opts: { id?: string; source?: FeatureSource } = {}): FeatureView {
  const fields: Record<string, string> = {};
  const urlProblem = siteUrlProblem(cfg, input.url);
  if (urlProblem) fields.url = urlProblem;
  const unknown = input.audience.filter((a) => !cfg.segments.some((s) => s.id === a));
  if (unknown.length > 0) fields.audience = 'Pick groups from your list.';
  const images = input.images.map((img, i) => imageRecord(cfg, img, i, fields));
  if (Object.keys(fields).length > 0) throw new ApiHttpError(400, 'bad_request', 'Please check the highlighted fields.', fields);
  const existing = opts.id ? getFeatureRecord(store, opts.id) : null;
  if (opts.id && !existing) throw new ApiHttpError(404, 'not_found', 'That feature does not exist.');
  const record = saveFeature(
    store,
    {
      id: existing?.id ?? featureIdFrom(input.name, store),
      name: input.name.trim(),
      url: input.url.trim(),
      status: input.live ? 'live' : 'hidden',
      audience: input.audience.length > 0 ? input.audience : cfg.segments.map((s) => s.id),
      priority: input.priority ?? existing?.priority ?? 1,
      angleHint: input.description?.trim() || null,
      images,
      source: existing?.source ?? opts.source ?? 'app',
    },
    actor,
  );
  return featureView(record, cfg.tokenSecret, lastSentMap(store).get(record.id));
}
