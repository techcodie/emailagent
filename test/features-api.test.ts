import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FeatureView } from '../src/api/contract.js';
import { loadConfig } from '../src/config.js';
import { listFeatures } from '../src/db/features-repo.js';
import { discoverFeatures, menuLinks, NOT_FEATURES } from '../src/features/discover.js';
import type { LlmClient, LlmJsonRequest, LlmJsonResponse } from '../src/llm/client.js';
import { addUser, signedIn, testApp } from './helpers/app.js';
import { memoryStore, testEnv } from './helpers/config.js';
import { startSiteServer, type SiteServer } from './helpers/site-server.js';

const image = { url: 'https://www.example.com/img/fabrics.png', alt: 'Fabric swatches', owner: 'Our team', rights: 'owned', showsPeople: false, peopleRelease: false, aiMade: false };

describe('features API', () => {
  it('adds, edits, switches live and deletes features; unconfirmed images are never used', async () => {
    const { app, rt } = testApp({ FEATURES_FILE: 'test/fixtures/none.yaml' });
    await addUser(rt, 'approver@example.com', 'approver');
    const b = await signedIn(app, 'approver@example.com');
    const created = await b.post('/api/features', { name: 'Fabric Library', url: 'https://www.example.com/fabrics', description: 'Order swatches', audience: ['fashion'], live: true, images: [{ ...image, rights: 'unconfirmed' }] });
    expect(created.statusCode).toBe(200);
    const view = created.json() as FeatureView;
    expect(view).toMatchObject({ id: 'fabric-library', ready: false, source: 'app' });
    expect(view.images[0]).toMatchObject({ rights: 'unconfirmed', usable: false });
    expect(listFeatures(rt.store)[0]?.images).toEqual([]);

    const fixed = (await b.post('/api/features/fabric-library', { images: [image] }, 'PATCH')).json() as FeatureView;
    expect(fixed).toMatchObject({ ready: true, notReadyReason: null });
    expect(listFeatures(rt.store)[0]?.images).toHaveLength(1);

    const off = (await b.post('/api/features/fabric-library/live', { live: false })).json() as FeatureView;
    expect(off.live).toBe(false);
    expect(off.notReadyReason).toMatch(/Switched off/);

    const elsewhere = await b.post('/api/features', { name: 'Other', url: 'https://evil.example.net/x', audience: [], live: true, images: [] });
    expect(elsewhere.statusCode).toBe(400);
    expect((await b.post('/api/features/fabric-library', {}, 'DELETE')).json()).toEqual([]);
  });

  it('imports the version 1 YAML the first time the list is read', async () => {
    const { app, rt } = testApp();
    await addUser(rt, 'viewer@example.com', 'viewer');
    const b = await signedIn(app, 'viewer@example.com');
    const list = (await b.get('/api/features')).json() as FeatureView[];
    expect(list.length).toBeGreaterThan(0);
    expect(list.every((f) => f.source === 'yaml')).toBe(true);
    expect((await b.post('/api/features', { name: 'x', url: 'https://www.example.com/x', audience: [], live: true, images: [] })).statusCode).toBe(403);
  });
});

describe('pages that are never a feature', () => {
  it('leaves out sign-in, contact, about and FAQ pages but keeps product pages', () => {
    for (const path of ['/login', '/contact-us', '/about', '/about-us/', '/faq', '/privacy.html']) expect(NOT_FEATURES.test(path)).toBe(true);
    for (const path of ['/rentals', '/fabric-library.html', '/features/tech-pack', '/aboutique']) expect(NOT_FEATURES.test(path)).toBe(false);
  });
});

describe('finding features on the website', () => {
  let site: SiteServer;
  beforeAll(async () => {
    site = await startSiteServer();
  });
  afterAll(async () => {
    await site.close();
  });

  const cfgFor = () => loadConfig(testEnv({ SITE_URL: site.url, ALLOW_PRIVATE_FETCH: 'true', SITE_ALLOWED_HOSTS: '' }));

  it('reads the menu and sitemap of the same site only and proposes pages offline', async () => {
    const store = memoryStore();
    const result = await discoverFeatures({ store, cfg: cfgFor(), llm: null });
    expect(result.usedClaude).toBe(false);
    const urls = result.proposals.map((p) => p.url);
    expect(urls).toEqual(expect.arrayContaining([`${site.url}/fabric-library.html`, `${site.url}/tech-pack.html`]));
    expect(urls.some((u) => u.includes('blog.example.org'))).toBe(false);
    expect(result.pagesRead).toBeLessThanOrEqual(25);
    const fabric = result.proposals.find((p) => p.url.endsWith('/fabric-library.html'));
    expect(fabric?.name).toBeTruthy();
    expect(fabric?.images.length).toBeGreaterThan(0);
    expect(fabric?.images.every((i) => /\.(png|jpe?g|gif)$/.test(i.url))).toBe(true);
  });

  it('lets Claude pick pages, but only among the pages it was shown', async () => {
    const store = memoryStore();
    const fake: LlmClient = {
      name: 'fake',
      async json<T>(req: LlmJsonRequest<T>): Promise<LlmJsonResponse<T>> {
        expect(req.step).toBe('discover');
        const data = {
          features: [
            { url: `${site.url}/tech-pack.html`, name: 'Tech Pack Builder', description: 'Turns sketches into tech packs.' },
            { url: 'https://evil.example.net/', name: 'Not ours', description: 'x' },
          ],
        };
        return { data: data as T, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }, model: req.model };
      },
    };
    const result = await discoverFeatures({ store, cfg: cfgFor(), llm: fake });
    expect(result.usedClaude).toBe(true);
    expect(result.proposals.map((p) => p.name)).toEqual(['Tech Pack Builder']);
  });

  it('finds menu links inside nav and header first', () => {
    const html = '<header><nav><a href="/a">A</a><a href="https://x.example.org/b">B</a></nav></header><main><a href="/c">C</a></main>';
    expect(menuLinks(html, 'https://www.example.com/')).toEqual(['https://www.example.com/a', 'https://x.example.org/b']);
  });
});
