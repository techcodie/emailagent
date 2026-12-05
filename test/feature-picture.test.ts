import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DiscoverResult } from '../src/api/contract.js';
import { loadConfig } from '../src/config.js';
import { fetchPicture, PICTURE_MAX_BYTES, picturePath, pictureSignatureOk, signPicture } from '../src/features/picture.js';
import { FetchBlockedError } from '../src/site/safe-fetch.js';
import { addUser, signedIn, testApp } from './helpers/app.js';
import { testEnv } from './helpers/config.js';
import { SITE_ROOT, startSiteServer, type SiteServer } from './helpers/site-server.js';

let site: SiteServer;

beforeAll(async () => {
  site = await startSiteServer();
});

afterAll(async () => {
  await site.close();
});

/** The local test site: 127.0.0.1 is reachable only because ALLOW_PRIVATE_FETCH is on, as in the discovery tests. */
const localSite = (): Record<string, string> => ({ SITE_URL: site.url, ALLOW_PRIVATE_FETCH: 'true', SITE_ALLOWED_HOSTS: '', FEATURES_FILE: 'test/fixtures/none.yaml' });

async function blockedReason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof FetchBlockedError) return err.reason;
    throw err;
  }
  throw new Error('expected the fetch to be refused');
}

async function approverApp(env: Record<string, string> = localSite()) {
  const { app, rt } = testApp(env);
  await addUser(rt, 'approver@example.com', 'approver');
  const b = await signedIn(app, 'approver@example.com');
  return { app, rt, b };
}

describe('signed picture addresses', () => {
  it('sign the address with a key of their own, so another address or secret does not match', () => {
    const secret = loadConfig(testEnv()).tokenSecret;
    const url = 'https://www.example.com/img/fabrics.png';
    const sig = signPicture(secret, url);
    expect(pictureSignatureOk(secret, url, sig)).toBe(true);
    expect(pictureSignatureOk(secret, 'https://www.example.com/img/other.png', sig)).toBe(false);
    expect(pictureSignatureOk('another-secret-that-is-long-enough-to-use', url, sig)).toBe(false);
    expect(pictureSignatureOk(secret, url, '')).toBe(false);
    expect(pictureSignatureOk(secret, url, undefined)).toBe(false);
    expect(pictureSignatureOk(secret, url, `${sig}x`)).toBe(false);
    // A derived key, not TOKEN_SECRET itself.
    expect(sig).not.toBe(createHmac('sha256', secret).update(url).digest('base64url'));
    expect(picturePath(secret, url)).toBe(`/api/features/picture?u=${encodeURIComponent(url)}&s=${sig}`);
  });
});

describe('GET /api/features/picture', () => {
  it('serves a signed picture from the website with its own type, nosniff and a short private cache', async () => {
    const { rt, b } = await approverApp();
    const res = await b.get(picturePath(rt.cfg.tokenSecret, `${site.url}/images/fabric-library.png`));
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('private, max-age=600');
    expect(res.rawPayload.equals(readFileSync(join(SITE_ROOT, 'images/fabric-library.png')))).toBe(true);
  });

  it('refuses a wrong or missing signature', async () => {
    const { rt, b } = await approverApp();
    const url = `${site.url}/images/fabric-library.png`;
    const other = `${site.url}/images/tech-pack.jpg`;
    const wrong = await b.get(`/api/features/picture?u=${encodeURIComponent(url)}&s=${signPicture(rt.cfg.tokenSecret, other)}`);
    expect(wrong.statusCode).toBe(403);
    expect(wrong.headers['content-type']).toMatch(/^application\/json/);
    expect((await b.get(`/api/features/picture?u=${encodeURIComponent(url)}&s=`)).statusCode).toBe(403);
    expect((await b.get(`/api/features/picture?u=${encodeURIComponent(url)}`)).statusCode).toBe(403);
    expect((await b.get(`/api/features/picture?s=${signPicture(rt.cfg.tokenSecret, url)}`)).statusCode).toBe(400);
  });

  it('needs a signed-in person whose role may find features', async () => {
    const { app, rt } = testApp(localSite());
    await addUser(rt, 'viewer@example.com', 'viewer');
    await addUser(rt, 'owner@example.com', 'owner');
    const path = picturePath(rt.cfg.tokenSecret, `${site.url}/images/fabric-library.png`);
    expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(401);
    expect((await (await signedIn(app, 'viewer@example.com')).get(path)).statusCode).toBe(403);
    expect((await (await signedIn(app, 'owner@example.com')).get(path)).statusCode).toBe(200);
  });

  it('passes on JPEG, PNG, WebP and GIF, but never SVG or a page dressed as a picture', async () => {
    const { rt, b } = await approverApp();
    const get = (path: string) => b.get(picturePath(rt.cfg.tokenSecret, `${site.url}${path}`));
    expect((await get('/images/tech-pack.jpg')).headers['content-type']).toBe('image/jpeg');
    expect((await get('/images/t.gif')).headers['content-type']).toBe('image/gif');
    expect((await get('/email/swatches.webp')).headers['content-type']).toBe('image/webp');
    for (const path of ['/picture/logo.svg', '/images/icons/search.svg', '/picture/page.png', '/fabric-library.html', '/images/missing.png']) {
      const res = await get(path);
      expect(res.statusCode, path).toBe(404);
      expect(res.headers['content-type'], path).toMatch(/^application\/json/);
      expect(res.body, path).not.toContain('<svg');
    }
  });

  it('stops a picture larger than about 5 MB', async () => {
    const { rt, b } = await approverApp();
    expect((await b.get(picturePath(rt.cfg.tokenSecret, `${site.url}/picture/big.png`))).statusCode).toBe(404);
    const cfg = loadConfig(testEnv(localSite()));
    expect(PICTURE_MAX_BYTES).toBe(5_000_000);
    expect(await blockedReason(fetchPicture(cfg, `${site.url}/picture/big.png`))).toBe('too_big');
  });

  it('never fetches a private or loopback address, even with a good signature', async () => {
    // As in production: ALLOW_PRIVATE_FETCH is off, so the hosts being on the allow list is not enough.
    const env = { SITE_URL: 'https://www.example.com', SITE_ALLOWED_HOSTS: '127.0.0.1,localhost', FEATURES_FILE: 'test/fixtures/none.yaml' };
    const cfg = loadConfig(testEnv(env));
    const port = new URL(site.url).port;
    expect(await blockedReason(fetchPicture(cfg, `https://127.0.0.1:${port}/images/logo.png`))).toBe('private_address');
    expect(await blockedReason(fetchPicture(cfg, `https://localhost:${port}/images/logo.png`))).toBe('private_address');
    expect(await blockedReason(fetchPicture(cfg, `${site.url}/images/logo.png`))).toBe('https_required');
    const { rt, b } = await approverApp(env);
    expect((await b.get(picturePath(rt.cfg.tokenSecret, `https://127.0.0.1:${port}/images/logo.png`))).statusCode).toBe(404);
  });

  it('checks a redirect again', async () => {
    expect(await blockedReason(fetchPicture(loadConfig(testEnv(localSite())), `${site.url}/redirect-external`))).toBe('host_not_allowed');
  });
});

describe('finding features shows pictures through the app', () => {
  it('gives each proposed picture a signed same-origin preview and keeps the website address to save', async () => {
    const { rt, b } = await approverApp();
    const found = await b.post('/api/features/discover');
    expect(found.statusCode).toBe(200);
    const images = (found.json() as DiscoverResult).proposals.flatMap((p) => p.images);
    expect(images.length).toBeGreaterThan(0);
    for (const img of images) {
      expect(img.url.startsWith(`${site.url}/`)).toBe(true);
      const preview = new URL(img.preview, 'https://agent.example.com');
      expect(preview.origin + preview.pathname).toBe('https://agent.example.com/api/features/picture');
      expect(preview.searchParams.get('u')).toBe(img.url);
      expect(pictureSignatureOk(rt.cfg.tokenSecret, img.url, preview.searchParams.get('s'))).toBe(true);
    }
    const first = images[0];
    const shown = await b.get(first?.preview ?? '');
    expect(shown.statusCode).toBe(200);
    expect(shown.headers['content-type']).toMatch(/^image\/(png|jpeg|gif)$/);
  });
});
