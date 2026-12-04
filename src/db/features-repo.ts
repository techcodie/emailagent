/**
 * Features live in the database and are edited in the app. config/features.yaml (version 1) is
 * imported once when the table is empty. The writer only ever sees images whose rights a person
 * confirmed: discovered images stay hidden until then.
 */
import { existsSync } from 'node:fs';
import type { Config } from '../config.js';
import { loadFeatures } from '../features.js';
import type { Feature, FeatureImage, FeatureStatus } from '../types.js';
import type { Store } from './store.js';

type Row = Record<string, unknown>;

export type FeatureSource = 'yaml' | 'app' | 'discovered' | 'demo';

/** An image as saved: rights may still be unconfirmed (license null) for discovered images. */
export interface FeatureImageRecord extends Omit<FeatureImage, 'license'> {
  license: 'owned' | 'licensed' | null;
  /** A person confirmed the company owns or licensed it. Only confirmed images reach emails. */
  confirmed: boolean;
}

export interface FeatureRecord extends Omit<Feature, 'images'> {
  images: FeatureImageRecord[];
  source: FeatureSource;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export type FeatureRecordInput = Omit<FeatureRecord, 'createdAt' | 'updatedAt' | 'position'> & { position?: number };

function toRecord(r: Row): FeatureRecord {
  return {
    id: String(r.id),
    name: String(r.name),
    url: String(r.url),
    status: String(r.status) as FeatureStatus,
    audience: parseList<string>(r.audience),
    priority: Number(r.priority),
    angleHint: r.angle_hint === null ? null : String(r.angle_hint),
    images: parseList<FeatureImageRecord>(r.images),
    source: String(r.source) as FeatureSource,
    position: Number(r.position),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
  };
}

function parseList<T>(v: unknown): T[] {
  if (typeof v !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(v);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

/** Only confirmed images with known rights, in the version 1 shape. */
function usableImages(images: readonly FeatureImageRecord[]): FeatureImage[] {
  const out: FeatureImage[] = [];
  for (const { confirmed, license, ...rest } of images) {
    if (confirmed && license) out.push({ ...rest, license });
  }
  return out;
}

export function listFeatureRecords(store: Store): FeatureRecord[] {
  return (store.db.prepare('SELECT * FROM features ORDER BY position, created_at, id').all() as Row[]).map(toRecord);
}

/** Features as the pipeline, picker and MCP tools know them (version 1 shape, confirmed images only). */
export function listFeatures(store: Store): Feature[] {
  return listFeatureRecords(store).map(({ source: _s, position: _p, createdAt: _c, updatedAt: _u, images, ...f }) => ({
    ...f,
    images: usableImages(images),
  }));
}

export function getFeatureRecord(store: Store, id: string): FeatureRecord | null {
  const row = store.db.prepare('SELECT * FROM features WHERE id = ?').get(id) as Row | undefined;
  return row ? toRecord(row) : null;
}

/** Creates or replaces a feature (by id) and audits `feature.save`. */
export function saveFeature(store: Store, record: FeatureRecordInput, actor: string): FeatureRecord {
  const now = new Date().toISOString();
  return store.tx(() => {
    const existing = getFeatureRecord(store, record.id);
    const position = record.position ?? existing?.position ?? nextPosition(store);
    store.db
      .prepare(
        `INSERT INTO features (id, name, url, status, audience, priority, angle_hint, images, source, position, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, url = excluded.url, status = excluded.status,
           audience = excluded.audience, priority = excluded.priority, angle_hint = excluded.angle_hint,
           images = excluded.images, source = excluded.source, position = excluded.position, updated_at = excluded.updated_at`,
      )
      .run(
        record.id,
        record.name,
        record.url,
        record.status,
        JSON.stringify(record.audience),
        record.priority,
        record.angleHint,
        JSON.stringify(record.images),
        record.source,
        position,
        existing?.createdAt ?? now,
        now,
      );
    store.audit(actor, 'feature.save', null, { featureId: record.id, name: record.name, created: existing === null });
    return getFeatureRecord(store, record.id) as FeatureRecord;
  });
}

export function deleteFeature(store: Store, id: string, actor: string): boolean {
  return store.tx(() => {
    const existing = getFeatureRecord(store, id);
    if (!existing) return false;
    store.db.prepare('DELETE FROM features WHERE id = ?').run(id);
    store.audit(actor, 'feature.delete', null, { featureId: id, name: existing.name });
    return true;
  });
}

/** Switches a feature live (it may be the weekly pick) or hidden, and audits `feature.live`. */
export function setFeatureLive(store: Store, id: string, live: boolean, actor: string): FeatureRecord | null {
  return store.tx(() => {
    const existing = getFeatureRecord(store, id);
    if (!existing) return null;
    store.db.prepare('UPDATE features SET status = ?, updated_at = ? WHERE id = ?').run(live ? 'live' : 'hidden', new Date().toISOString(), id);
    store.audit(actor, 'feature.live', null, { featureId: id, name: existing.name, live });
    return getFeatureRecord(store, id);
  });
}

function nextPosition(store: Store): number {
  const row = store.db.prepare('SELECT COALESCE(MAX(position), -1) + 1 AS p FROM features').get() as Row;
  return Number(row.p);
}

/**
 * Imports config/features.yaml once: only when the table is empty, it was never imported, and the
 * file exists. Its images were cleared by a person in the file, so they arrive confirmed. A file
 * with problems throws the same plain error version 1 gave.
 */
export function importFeaturesYamlOnce(store: Store, cfg: Config): number {
  if (store.getMeta('features_imported_at')) return 0;
  const count = Number((store.db.prepare('SELECT COUNT(*) AS n FROM features').get() as Row).n);
  if (count > 0 || !existsSync(cfg.site.featuresFile)) return 0;
  const features = loadFeatures(cfg);
  const now = new Date().toISOString();
  store.tx(() => {
    const insert = store.db.prepare(
      `INSERT OR IGNORE INTO features (id, name, url, status, audience, priority, angle_hint, images, source, position, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'yaml', ?, ?, ?)`,
    );
    features.forEach((f, i) => {
      const images: FeatureImageRecord[] = f.images.map((img) => ({ ...img, confirmed: true }));
      insert.run(f.id, f.name, f.url, f.status, JSON.stringify(f.audience), f.priority, f.angleHint, JSON.stringify(images), i, now, now);
    });
    store.setMeta('features_imported_at', now);
  });
  return features.length;
}

/** What the pipeline, the scheduler, the CLI and MCP read: the YAML imported once, then the database. */
export function featuresFromStore(store: Store, cfg: Config): Feature[] {
  importFeaturesYamlOnce(store, cfg);
  return listFeatures(store);
}
