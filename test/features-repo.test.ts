import { describe, expect, it } from 'vitest';
import { featuresFromStore, getFeatureRecord, importFeaturesYamlOnce, listFeatureRecords, listFeatures, saveFeature, setFeatureLive } from '../src/db/features-repo.js';
import { memoryStore, testConfig } from './helpers/config.js';

describe('features repository', () => {
  it('imports features.yaml once, with its images confirmed', () => {
    const store = memoryStore();
    const cfg = testConfig();
    const imported = importFeaturesYamlOnce(store, cfg);
    expect(imported).toBeGreaterThan(0);
    expect(store.getMeta('features_imported_at')).not.toBeNull();
    const records = listFeatureRecords(store);
    expect(records.every((r) => r.source === 'yaml')).toBe(true);
    expect(records.flatMap((r) => r.images).every((i) => i.confirmed)).toBe(true);
    // Never again, even if every feature is deleted later.
    store.db.prepare('DELETE FROM features').run();
    expect(importFeaturesYamlOnce(store, cfg)).toBe(0);
    expect(featuresFromStore(store, cfg)).toEqual([]);
  });

  it('hides unconfirmed images from the pipeline and switches features live', () => {
    const store = memoryStore();
    saveFeature(
      store,
      {
        id: 'lookbook',
        name: 'Lookbook builder',
        url: 'https://www.example.com/lookbook',
        status: 'hidden',
        audience: ['fashion'],
        priority: 1,
        angleHint: null,
        source: 'discovered',
        images: [
          { id: 'a', url: 'https://www.example.com/a.png', alt: 'A', owner: 'Our team', license: 'owned', showsPeople: false, peopleRelease: false, aiMade: false, bytes: null, confirmed: true },
          { id: 'b', url: 'https://www.example.com/b.png', alt: 'B', owner: '', license: null, showsPeople: false, peopleRelease: false, aiMade: false, bytes: null, confirmed: false },
        ],
      },
      'app (Anil)',
    );
    const [feature] = listFeatures(store);
    expect(feature?.images.map((i) => i.id)).toEqual(['a']);
    expect(feature?.images[0]).not.toHaveProperty('confirmed');
    expect(setFeatureLive(store, 'lookbook', true, 'app (Anil)')?.status).toBe('live');
    expect(getFeatureRecord(store, 'lookbook')?.images).toHaveLength(2);
    expect(store.auditLog().map((e) => e.action)).toEqual(['feature.live', 'feature.save']);
  });
});
