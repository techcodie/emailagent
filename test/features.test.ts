import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { discoverFromSitemap, eligibleImages, loadFeatures, parseFeatures, pickNext, recentSend, unsendableReason } from '../src/features.js';
import type { Feature, FeatureHistory } from '../src/types.js';
import { testConfig } from './helpers/config.js';
import { startSiteServer, type SiteServer } from './helpers/site-server.js';

const cfg = testConfig();
const NOW = new Date('2026-12-07T04:30:00Z'); // Monday 10:00 IST
const weeksAgo = (weeks: number): string => new Date(NOW.getTime() - weeks * 7 * 86_400_000).toISOString();
const sent = (featureId: string, segment: string, weeks: number): FeatureHistory => ({ featureId, segment, at: weeksAgo(weeks) });

function feature(id: string, overrides: Partial<Feature> = {}): Feature {
  return {
    id,
    name: id,
    url: `https://www.example.com/${id}`,
    status: 'live',
    audience: ['fashion', 'film_ott'],
    priority: 1,
    angleHint: null,
    images: [],
    ...overrides,
  };
}

describe('loading features.yaml', () => {
  it('loads the test register into camelCase features', () => {
    const features = loadFeatures(cfg);
    expect(features.map((f) => f.id)).toEqual(['fabric-library', 'tech-pack', 'consultants', 'costume-rental', 'vendor-directory']);
    expect(features[0]).toEqual({
      id: 'fabric-library',
      name: 'Fabric library',
      url: 'https://www.example.com/fabrics',
      status: 'live',
      audience: ['fashion', 'film_ott'],
      priority: 2,
      angleHint: 'Find a fabric by colour, weave or weight',
      images: [
        {
          id: 'fabric-grid',
          url: 'https://www.example.com/email/fabric-grid.png',
          alt: 'The fabric library showing swatches in a grid',
          owner: 'Our team (screenshot)',
          license: 'owned',
          showsPeople: false,
          peopleRelease: false,
          aiMade: false,
          bytes: 328,
        },
        expect.objectContaining({ id: 'fabric-mockup', aiMade: true }),
      ],
    });
    const byId = new Map(features.map((f) => [f.id, f]));
    expect(byId.get('costume-rental')).toMatchObject({ status: 'beta', angleHint: null, images: [] });
    expect(byId.get('vendor-directory')?.status).toBe('hidden');
  });

  it('accepts the example register with only the site host allowed (as in .env.example)', () => {
    const text = readFileSync('config/features.example.yaml', 'utf8');
    const result = parseFeatures(text, testConfig({ SITE_ALLOWED_HOSTS: '' }));
    expect(result.problems).toEqual([]);
    expect(result.features).toHaveLength(6);
    expect(result.features.filter((f) => f.status === 'live').map((f) => f.id)).toEqual([
      'fabric-library', 'tech-pack', 'consultants', 'costume-rental',
    ]);
  });

  it('collects every problem, naming the feature in each, and returns only clean features', () => {
    const yaml = `
features:
  - id: Bad Id
    name: Bad id
    url: https://www.example.com/bad
    status: live
    audience: [fashion]
  - id: dup
    name: First
    url: https://www.example.com/dup
    status: live
    audience: [fashion]
  - id: dup
    name: Second
    url: https://www.example.com/dup-2
    status: live
    audience: [fashion]
  - id: plain-http
    name: Plain http
    url: http://www.example.com/plain
    status: live
    audience: [fashion]
  - id: elsewhere
    name: Elsewhere
    url: https://evil.example.net/page
    status: coming_soon
    audience: [fashion, tv]
    priority: 5
    images:
      - id: shot
        url: https://images.example.org/shot.png
        alt: A screenshot
        owner: Someone
        license: borrowed
        shows_people: maybe
        ai_made: false
  - name: No id
    url: https://www.example.com/no-id
    status: live
    audience: [fashion]
  - id: typo
    name: Typo
    url: https://www.example.com/typo
    status: live
    audience: fashion
    priorty: 2
  - id: on-cdn
    name: On the CDN host
    url: https://cdn.example.com/page
    status: live
    audience: film_ott
`;
    const { features, problems } = parseFeatures(yaml, cfg);
    expect(features.map((f) => f.id)).toEqual(['dup', 'on-cdn']);
    expect(features[1]?.audience).toEqual(['film_ott']);
    for (const problem of problems) expect(problem).toMatch(/^Feature ("[^"]+"|#\d+): /);
    const expected = [
      'Feature "Bad Id": id must use only a-z, 0-9 and "-"',
      'Feature "dup": id is used by another feature',
      'Feature "plain-http": url must be an https address on an allowed host',
      'Feature "elsewhere": url must be an https address on an allowed host',
      'Feature "elsewhere": status must be live, beta or hidden',
      'Feature "elsewhere": audience has "tv", which is not a segment id',
      'Feature "elsewhere": priority must be 1, 2 or 3',
      'Feature "elsewhere": image "shot": url must be an https address on an allowed host',
      'Feature "elsewhere": image "shot": license must be owned or licensed',
      'Feature "elsewhere": image "shot": shows_people must be true or false',
      'Feature #6: id is required',
      'Feature "typo": unknown field "priorty"',
    ];
    for (const text of expected) expect(problems.some((p) => p.startsWith(text)), text).toBe(true);
    expect(problems).toHaveLength(expected.length);
  });

  it('allows http pages only with ALLOW_PRIVATE_FETCH, and still only on allowed hosts', () => {
    const yaml = 'features:\n  - { id: local, name: Local, url: "http://www.example.com/x", status: live, audience: [fashion] }\n';
    expect(parseFeatures(yaml, cfg).problems).toHaveLength(1);
    expect(parseFeatures(yaml, testConfig({ ALLOW_PRIVATE_FETCH: 'true' })).problems).toEqual([]);
    const offHost = yaml.replace('www.example.com', 'other.example.org');
    expect(parseFeatures(offHost, testConfig({ ALLOW_PRIVATE_FETCH: 'true' })).problems[0]).toMatch(/allowed host/);
  });

  it('checks image records', () => {
    const yaml = `
features:
  - id: pics
    name: Pictures
    url: https://www.example.com/pics
    status: live
    audience: [fashion]
    images:
      - { id: a, url: "https://www.example.com/a.png", alt: A, owner: Us, license: owned, shows_people: false, ai_made: false, bytes: 0 }
      - { id: a, url: "https://www.example.com/b.png", alt: B, owner: Us, license: owned, ai_made: false }
      - { id: c, url: "https://www.example.com/c.png", alt: "${'x'.repeat(126)}", owner: "", license: owned, shows_people: false, ai_made: false, colour: red }
      - just a string
`;
    const { features, problems } = parseFeatures(yaml, cfg);
    expect(features).toEqual([]);
    expect(problems).toEqual([
      'Feature "pics": image "a": bytes must be a whole number above 0',
      'Feature "pics": image "a": id is used twice in this feature',
      'Feature "pics": image "a": shows_people must be set to true or false',
      'Feature "pics": image "c": unknown field "colour"',
      'Feature "pics": image "c": alt must be at most 125 characters',
      'Feature "pics": image "c": owner is required (who owns the image)',
      'Feature "pics": image #4: must be a map of fields (id, url, alt, owner, license, …)',
    ]);
  });

  it('never throws, whatever the text', () => {
    const bomb = ['a: &a [x, x, x, x, x, x, x, x, x]', 'b: &b [*a, *a, *a, *a, *a, *a, *a, *a, *a]', 'c: &c [*b, *b, *b, *b, *b, *b, *b, *b, *b]', 'features: *c'].join('\n');
    const cases: Array<[unknown, RegExp]> = [
      ['', /must start with a "features:" list/],
      ['features: [', /not valid YAML/],
      ['- a\n- b', /must start with a "features:" list/],
      ['features: 3', /"features" must be a list/],
      ['features:\n  - 42', /Feature #1: must be a map/],
      ['features:\n  a: 1\n  a: 2', /not valid YAML/],
      [bomb, /could not be read/],
      [null, /must be text/],
    ];
    for (const [input, problem] of cases) {
      const result = parseFeatures(input as string, cfg);
      expect(result.features).toEqual([]);
      expect(result.problems.join('\n')).toMatch(problem);
    }
    expect(parseFeatures('features:\n', cfg)).toEqual({ features: [], problems: [] });
  });

  it('loadFeatures throws with the list of problems, or when the file is missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'emailagent-features-'));
    const path = join(dir, 'features.yaml');
    writeFileSync(path, 'features:\n  - { id: x, name: X, url: "https://www.example.com/x", status: live, audience: [nobody] }\n');
    expect(() => loadFeatures(testConfig({ FEATURES_FILE: path }))).toThrow(/has 1 problem\(s\):\n- Feature "x": audience has "nobody"/);
    expect(() => loadFeatures(testConfig({ FEATURES_FILE: join(dir, 'missing.yaml') }))).toThrow(/does not exist/);
  });
});

describe('eligibleImages', () => {
  it('drops AI-made images and images of people without a release', () => {
    const byId = new Map(loadFeatures(cfg).map((f) => [f.id, f]));
    const ids = (id: string): string[] => eligibleImages(byId.get(id) ?? feature(id)).map((i) => i.id);
    expect(ids('fabric-library')).toEqual(['fabric-grid']);
    expect(ids('consultants')).toEqual(['consultants-profile']);
    expect(ids('tech-pack')).toEqual(['tech-pack-form']);
  });

  it('keeps people with a signed release', () => {
    const example = parseFeatures(readFileSync('config/features.example.yaml', 'utf8'), cfg).features;
    const consultants = example.find((f) => f.id === 'consultants');
    expect(consultants && eligibleImages(consultants).map((i) => i.id)).toEqual(['consultants-profile', 'consultants-workshop']);
  });
});

describe('pickNext', () => {
  const features = loadFeatures(cfg);
  const segments = cfg.segments;
  const opts = { now: NOW, repeatGapWeeks: 8, lastSegment: null as string | null };

  it('starts with the first segment and the highest priority, never sent', () => {
    const pick = pickNext(features, [], segments, opts);
    expect(pick?.feature.id).toBe('fabric-library');
    expect(pick?.segment).toBe('fashion');
    expect(pick?.reason).toMatch(/^"Fabric library" for Fashion designers and labels: it has never been sent to this group, priority 2/);
  });

  it('alternates segments', () => {
    const pick = pickNext(features, [sent('fabric-library', 'fashion', 1)], segments, { ...opts, lastSegment: 'fashion' });
    expect(pick?.segment).toBe('film_ott');
    expect(pick?.feature.id).toBe('fabric-library');
    expect(pick?.reason).toMatch(/the last email went to Fashion designers and labels\.$/);
  });

  it('skips a feature sent to the segment within the repeat gap', () => {
    const history = [sent('fabric-library', 'fashion', 7)];
    expect(pickNext(features, history, segments, opts)?.feature.id).toBe('tech-pack'); // tie with consultants: file order
    const fabricOnly = features.filter((f) => f.id === 'fabric-library');
    const fashionOnly = segments.filter((s) => s.id === 'fashion');
    expect(pickNext(fabricOnly, history, fashionOnly, opts)).toBeNull();
    expect(pickNext(fabricOnly, history, fashionOnly, { ...opts, repeatGapWeeks: 7 })?.feature.id).toBe('fabric-library');
    // A feature never sent to the segment always outscores one that was.
    expect(pickNext(features, history, segments, { ...opts, repeatGapWeeks: 0 })?.feature.id).toBe('tech-pack');
  });

  it('scores priority × weeks since the last send to that segment', () => {
    const history = [sent('fabric-library', 'fashion', 10), sent('tech-pack', 'fashion', 30), sent('consultants', 'fashion', 9)];
    const pick = pickNext(features, history, segments, opts);
    expect(pick?.feature.id).toBe('tech-pack'); // 1 × 30 beats 2 × 10
    expect(pick?.reason).toContain('it last went to this group 30 weeks ago');
    const later = [sent('fabric-library', 'fashion', 20), sent('tech-pack', 'fashion', 30), sent('consultants', 'fashion', 9)];
    expect(pickNext(features, later, segments, opts)?.feature.id).toBe('fabric-library'); // 2 × 20 beats 1 × 30
  });

  it('uses the latest send when a feature went to a segment more than once', () => {
    const history = [sent('fabric-library', 'fashion', 40), sent('fabric-library', 'fashion', 2)];
    expect(pickNext(features, history, segments, opts)?.feature.id).toBe('tech-pack');
  });

  it('honours preferSegment, and falls back to another segment when it has no candidate', () => {
    const preferred = pickNext(features, [], segments, { ...opts, lastSegment: 'film_ott', preferSegment: 'film_ott' });
    expect(preferred?.segment).toBe('film_ott');
    expect(preferred?.reason).toMatch(/this group was asked for\.$/);
    const history = [sent('fabric-library', 'film_ott', 1), sent('consultants', 'film_ott', 2)];
    const fallback = pickNext(features, history, segments, { ...opts, preferSegment: 'film_ott' });
    expect(fallback?.segment).toBe('fashion');
    expect(fallback?.reason).toMatch(/Costume teams in film and OTT had no feature ready\.$/);
  });

  it('never picks a feature without an approved image, and says why it cannot be emailed', () => {
    const aiOnly = features.map((f) => (f.id === 'fabric-library' ? { ...f, images: f.images.filter((i) => i.aiMade) } : f));
    expect(pickNext(aiOnly, [], segments, opts)?.feature.id).toBe('tech-pack');
    expect(pickNext([feature('bare')], [], segments, opts)).toBeNull();
    expect(unsendableReason(feature('bare'))).toContain('"bare" has no approved image');
    expect(unsendableReason(feature('beta', { status: 'beta' }))).toContain('only live features are emailed');
    expect(unsendableReason(features.find((f) => f.id === 'fabric-library') ?? feature('x'))).toBeNull();
  });

  it('tells when a feature went to a group within the repeat gap', () => {
    const history = [sent('fabric-library', 'fashion', 7)];
    expect(recentSend(history, 'fabric-library', 'fashion', NOW, 8)?.getTime()).toBe(NOW.getTime() - 7 * 7 * 86_400_000);
    expect(recentSend(history, 'fabric-library', 'fashion', NOW, 7)).toBeNull();
    expect(recentSend(history, 'fabric-library', 'film_ott', NOW, 8)).toBeNull();
  });

  it('never picks beta or hidden features, and returns null when nothing can go', () => {
    const notLive = features.filter((f) => f.status !== 'live');
    expect(pickNext(notLive, [], segments, opts)).toBeNull();
    const everythingRecent = features.flatMap((f) => [sent(f.id, 'fashion', 1), sent(f.id, 'film_ott', 1)]);
    expect(pickNext(features, everythingRecent, segments, opts)).toBeNull();
    expect(pickNext([feature('broken', { url: 'not a url' })], [], segments, opts)).toBeNull();
  });

  it('is deterministic and ignores the order of the history', () => {
    const history = [sent('fabric-library', 'fashion', 12), sent('consultants', 'film_ott', 9), sent('tech-pack', 'fashion', 11)];
    const a = pickNext(features, history, segments, { ...opts, lastSegment: 'film_ott' });
    const b = pickNext(features, [...history].reverse(), segments, { ...opts, lastSegment: 'film_ott' });
    expect(a).toEqual(b);
    expect(a).toMatchObject({ segment: 'fashion', feature: { id: 'consultants' } }); // never sent to fashion
  });

  it('starts with the first segment when lastSegment is unknown, and ignores an unknown preference', () => {
    expect(pickNext(features, [], segments, { ...opts, lastSegment: 'retired_segment' })?.segment).toBe('fashion');
    expect(pickNext(features, [], segments, { ...opts, lastSegment: 'fashion', preferSegment: 'nobody' })?.segment).toBe('film_ott');
  });

  it('validates its options', () => {
    expect(() => pickNext(features, [], segments, { ...opts, now: new Date('nonsense') })).toThrow(RangeError);
    expect(() => pickNext(features, [], segments, { ...opts, repeatGapWeeks: -1 })).toThrow(RangeError);
  });
});

describe('discoverFromSitemap', () => {
  let site: SiteServer;

  beforeAll(async () => {
    vi.stubEnv('OUTREACH_SILENT', '1'); // the skipped-sitemap warning is expected here
    site = await startSiteServer();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    await site.close();
  });

  it('lists allowed pages from the sitemap that no feature uses yet', async () => {
    const siteCfg = testConfig({ SITE_URL: site.url, ALLOW_PRIVATE_FETCH: 'true' });
    const known = [feature('fabric-library', { url: `${site.url}/fabric-library.html` })];
    const found = await discoverFromSitemap(siteCfg, known);
    expect(found).toEqual([
      { url: `${site.url}/`, title: null },
      { url: `${site.url}/tech-pack.html`, title: null },
      { url: `${site.url}/consultants.html`, title: null },
      { url: `${site.url}/injection.html`, title: null },
    ]);
  });

  /** A tiny server for sitemap shapes the fixture site does not have. */
  async function withSitemaps(
    routes: (origin: string) => Record<string, { status?: number; body: string | Buffer }>,
    run: (origin: string) => Promise<void>,
  ): Promise<void> {
    let origin = '';
    const server = createServer((req, res) => {
      const route = routes(origin)[req.url ?? '/'];
      res.writeHead(route?.status ?? (route ? 200 : 404), { 'content-type': 'application/xml' });
      res.end(route?.body ?? 'Not found');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    origin = typeof address === 'object' && address ? `http://127.0.0.1:${address.port}` : '';
    try {
      await run(origin);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  const urlset = (urls: string[]): string =>
    `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`;

  it('follows a sitemap index one level deep, skipping broken and off-site sitemaps', async () => {
    await withSitemaps(
      (origin) => ({
        '/sitemap.xml': {
          body: `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
            <sitemap><loc>${origin}/pages.xml</loc></sitemap>
            <sitemap><loc>${origin}/missing.xml</loc></sitemap>
            <sitemap><loc>https://other.example.org/sitemap.xml</loc></sitemap>
            <sitemap><loc>${origin}/more.xml.gz</loc></sitemap>
          </sitemapindex>`,
        },
        '/pages.xml': { body: urlset([`${origin}/a`, `${origin}/b?x=1&amp;y=2`, 'https://other.example.org/c']) },
        '/more.xml.gz': { body: gzipSync(urlset([`${origin}/d/`, `${origin}/a/`])) },
      }),
      async (origin) => {
        const found = await discoverFromSitemap(testConfig({ SITE_URL: origin, ALLOW_PRIVATE_FETCH: 'true' }), []);
        expect(found.map((f) => f.url)).toEqual([`${origin}/a`, `${origin}/b?x=1&y=2`, `${origin}/d/`]);
      },
    );
  });

  it('reads at most 500 addresses', async () => {
    await withSitemaps(
      (origin) => ({ '/sitemap.xml': { body: urlset(Array.from({ length: 600 }, (_, i) => `${origin}/page-${i}`)) } }),
      async (origin) => {
        const found = await discoverFromSitemap(testConfig({ SITE_URL: origin, ALLOW_PRIVATE_FETCH: 'true' }), []);
        expect(found).toHaveLength(500);
      },
    );
  });

  it('throws when the site has no sitemap, and refuses private sites under the normal settings', async () => {
    await withSitemaps(
      () => ({}),
      async (origin) => {
        await expect(discoverFromSitemap(testConfig({ SITE_URL: origin, ALLOW_PRIVATE_FETCH: 'true' }), [])).rejects.toThrow(/HTTP 404/);
      },
    );
    await expect(discoverFromSitemap(testConfig({ SITE_URL: 'https://127.0.0.1', SITE_ALLOWED_HOSTS: '' }), [])).rejects.toThrow(
      /private or reserved/,
    );
  });
});
