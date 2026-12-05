import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FeatureView } from '../src/api/contract.js';
import { previewLinks, renderEmail, sampleRecipient } from '../src/email/render.js';
import { picturePath, pictureSignatureOk, savedPicturePath, signPicture } from '../src/features/picture.js';
import { previewPictures, saveFeatureInput } from '../src/features/view.js';
import { addUser, signedIn, testApp } from './helpers/app.js';
import { campaignInput } from './helpers/inbox.js';
import { SITE_ROOT, startSiteServer, type SiteServer } from './helpers/site-server.js';

let site: SiteServer;

beforeAll(async () => {
  site = await startSiteServer();
});

afterAll(async () => {
  await site.close();
});

const localSite = (): Record<string, string> => ({ SITE_URL: site.url, ALLOW_PRIVATE_FETCH: 'true', SITE_ALLOWED_HOSTS: '', FEATURES_FILE: 'test/fixtures/none.yaml' });

/** An app with one saved feature whose picture is on the local test site, and a viewer and an approver. */
async function withSavedPicture() {
  const { app, rt } = testApp(localSite());
  await addUser(rt, 'viewer@example.com', 'viewer');
  await addUser(rt, 'approver@example.com', 'approver');
  const url = `${site.url}/images/fabric-library.png`;
  saveFeatureInput(
    rt.store,
    rt.cfg,
    {
      name: 'Fabric library',
      url: `${site.url}/fabric-library.html`,
      description: 'Swatches',
      audience: [],
      live: true,
      images: [{ url, alt: 'Swatches', owner: 'Our team', rights: 'owned', showsPeople: false, peopleRelease: false, aiMade: false }],
    },
    'test',
  );
  return { app, rt, url };
}

describe('saved picture addresses', () => {
  it('are signed under their own purpose, so a Find features signature does not open them, nor the reverse', () => {
    const secret = 'a-test-secret-that-is-long-enough-to-use-here';
    const url = 'https://www.example.com/img/fabrics.png';
    const saved = signPicture(secret, url, 'saved');
    const find = signPicture(secret, url, 'find');
    expect(saved).not.toBe(find);
    expect(pictureSignatureOk(secret, url, saved, 'saved')).toBe(true);
    expect(pictureSignatureOk(secret, url, find, 'saved')).toBe(false);
    expect(pictureSignatureOk(secret, url, saved, 'find')).toBe(false);
    expect(pictureSignatureOk(secret, url, saved)).toBe(false);
    expect(savedPicturePath(secret, url)).toBe(`/api/features/saved-picture?u=${encodeURIComponent(url)}&s=${saved}`);
  });
});

describe('GET /api/features/saved-picture', () => {
  it('serves a saved picture to anyone who may see Features, viewers included', async () => {
    const { app, rt, url } = await withSavedPicture();
    const path = savedPicturePath(rt.cfg.tokenSecret, url);
    expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(401);
    const viewer = await signedIn(app, 'viewer@example.com');
    const res = await viewer.get(path);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('private, max-age=600');
    expect(res.rawPayload.equals(readFileSync(join(SITE_ROOT, 'images/fabric-library.png')))).toBe(true);
    expect((await (await signedIn(app, 'approver@example.com')).get(path)).statusCode).toBe(200);
  });

  it('refuses a Find features signature, and a saved signature on the Find features route', async () => {
    const { app, rt, url } = await withSavedPicture();
    const viewer = await signedIn(app, 'viewer@example.com');
    const approver = await signedIn(app, 'approver@example.com');
    const u = encodeURIComponent(url);
    expect((await viewer.get(`/api/features/saved-picture?u=${u}&s=${signPicture(rt.cfg.tokenSecret, url, 'find')}`)).statusCode).toBe(403);
    expect((await approver.get(`/api/features/picture?u=${u}&s=${signPicture(rt.cfg.tokenSecret, url, 'saved')}`)).statusCode).toBe(403);
    expect((await viewer.get(`/api/features/saved-picture?u=${u}`)).statusCode).toBe(403);
    // Find features previews stay approver-only.
    expect((await viewer.get(picturePath(rt.cfg.tokenSecret, url))).statusCode).toBe(403);
    expect((await approver.get(picturePath(rt.cfg.tokenSecret, url))).statusCode).toBe(200);
  });

  it('fetches only addresses still saved on a feature, under the same type checks', async () => {
    const { app, rt } = await withSavedPicture();
    const viewer = await signedIn(app, 'viewer@example.com');
    const other = `${site.url}/images/tech-pack.jpg`;
    const notSaved = await viewer.get(savedPicturePath(rt.cfg.tokenSecret, other));
    expect(notSaved.statusCode).toBe(404);
    expect(notSaved.headers['content-type']).toMatch(/^application\/json/);
  });
});

describe('features list', () => {
  it('gives each saved picture a signed same-origin preview and keeps the website address', async () => {
    const { app, rt, url } = await withSavedPicture();
    const viewer = await signedIn(app, 'viewer@example.com');
    const list = (await viewer.get('/api/features')).json() as FeatureView[];
    const image = list[0]?.images[0];
    expect(image?.url).toBe(url);
    expect(image?.preview).toBe(savedPicturePath(rt.cfg.tokenSecret, url));
  });
});

describe('email preview pictures', () => {
  it('rewrite saved feature pictures to the signed address, and leave other remote pictures as they are', () => {
    const secret = 'a-test-secret-that-is-long-enough-to-use-here';
    const saved = 'https://www.example.com/img/a.png?w=600&h=400';
    const html = `<p><img src="${saved.replace(/&/g, '&amp;')}" alt="A"><img src="https://tracker.example.net/p.gif" alt=""><img src="/demo/x.png"></p>`;
    const out = previewPictures(html, secret, new Set([saved]));
    expect(out).toContain(`<img src="${savedPicturePath(secret, saved).replace(/&/g, '&amp;')}" alt="A">`);
    expect(out).toContain('<img src="https://tracker.example.net/p.gif" alt="">');
    expect(out).toContain('<img src="/demo/x.png">');
    expect(previewPictures(html, secret, new Set())).toBe(html);
  });

  it('load from the website in the app, as before: the preview keeps the address, as the sent email does', async () => {
    const { app, rt, url } = await withSavedPicture();
    const campaign = rt.store.createCampaign(campaignInput({ image: { id: 'img-1', url, alt: 'Swatches' } }));
    const viewer = await signedIn(app, 'viewer@example.com');
    const res = await viewer.get(`/api/emails/${campaign.id}/preview?size=desktop`);
    expect(res.statusCode).toBe(200);
    // Local mode (ALLOW_PRIVATE_FETCH) lets an http picture load too.
    expect(res.headers['content-security-policy']).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: https: http:; frame-ancestors 'self'");
    expect(res.body).toContain(`src="${url}"`);
    // The sandboxed frame sends no session cookie, so the preview never points at the signed-in route.
    expect(res.body).not.toContain('/api/features/saved-picture');
    const sent = renderEmail({ ...campaign, campaignId: campaign.id }, rt.cfg, sampleRecipient(), previewLinks(rt.cfg, campaign, campaign.linkUrl));
    expect(sent.html).toContain(`src="${url}"`);
    expect(sent.html).not.toContain('/api/features/saved-picture');
  });

  it('allow https pictures only, outside local mode', async () => {
    const { app, rt } = testApp({ FEATURES_FILE: 'test/fixtures/none.yaml' });
    await addUser(rt, 'viewer@example.com', 'viewer');
    const url = 'https://www.example.com/img/fabrics.png';
    const campaign = rt.store.createCampaign(campaignInput({ image: { id: 'img-1', url, alt: 'Swatches' } }));
    const res = await (await signedIn(app, 'viewer@example.com')).get(`/api/emails/${campaign.id}/preview?size=phone`);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-security-policy']).toBe("sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data: https:; frame-ancestors 'self'");
    expect(res.body).toContain(`src="${url}"`);
  });
});
