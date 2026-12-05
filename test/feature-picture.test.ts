import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { DiscoverResult } from '../src/api/contract.js';
import { loadConfig } from '../src/config.js';
import { fetchPicture, PICTURE_MAX_BYTES, pictureFetchOptions, picturePath, PictureError, pictureSignatureOk, pictureTypeOf, signPicture, TurnLimiter } from '../src/features/picture.js';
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
    // Each answer gives its place back: more answers in a row than there are places.
    for (let i = 0; i < 6; i++) expect((await b.get(picturePath(rt.cfg.tokenSecret, `${site.url}/images/logo.png`))).statusCode).toBe(200);
  });

  it('refuses a wrong or missing signature', async () => {
    const { rt, b } = await approverApp();
    const url = `${site.url}/images/fabric-library.png`;
    const other = `${site.url}/images/tech-pack.jpg`;
    const wrong = await b.get(`/api/features/picture?u=${encodeURIComponent(url)}&s=${signPicture(rt.cfg.tokenSecret, other)}`);
    expect(wrong.statusCode).toBe(403);
    expect(wrong.headers['content-type']).toMatch(/^application\/json/);
    expect(wrong.headers['cache-control']).toBe('no-store');
    expect((await b.get(`/api/features/picture?u=${encodeURIComponent(url)}&s=`)).statusCode).toBe(403);
    expect((await b.get(`/api/features/picture?u=${encodeURIComponent(url)}`)).statusCode).toBe(403);
    expect((await b.get(`/api/features/picture?s=${signPicture(rt.cfg.tokenSecret, url)}`)).statusCode).toBe(400);
    // A second address next to a signed one is not fetched.
    const twice = await b.get(`/api/features/picture?u=${encodeURIComponent(url)}&u=${encodeURIComponent(other)}&s=${signPicture(rt.cfg.tokenSecret, url)}`);
    expect(twice.statusCode).toBe(400);
  });

  it('needs a signed-in person whose role may find features', async () => {
    const { app, rt } = testApp(localSite());
    await addUser(rt, 'viewer@example.com', 'viewer');
    await addUser(rt, 'owner@example.com', 'owner');
    const path = picturePath(rt.cfg.tokenSecret, `${site.url}/images/fabric-library.png`);
    expect((await app.inject({ method: 'GET', url: path })).statusCode).toBe(401);
    expect((await app.inject({ method: 'HEAD', url: path })).statusCode).toBe(401);
    expect((await (await signedIn(app, 'viewer@example.com')).get(path)).statusCode).toBe(403);
    expect((await (await signedIn(app, 'owner@example.com')).get(path)).statusCode).toBe(200);
  });

  it('passes on JPEG, PNG, WebP and GIF, but never SVG or a page dressed as a picture', async () => {
    const { rt, b } = await approverApp();
    const get = (path: string) => b.get(picturePath(rt.cfg.tokenSecret, `${site.url}${path}`));
    expect((await get('/images/tech-pack.jpg')).headers['content-type']).toBe('image/jpeg');
    expect((await get('/images/t.gif')).headers['content-type']).toBe('image/gif');
    expect((await get('/email/swatches.webp')).headers['content-type']).toBe('image/webp');
    // The bytes decide the type: a real JPEG labelled image/png is sent as image/jpeg.
    const mislabelled = await get('/picture/jpeg-labelled.png');
    expect(mislabelled.statusCode).toBe(200);
    expect(mislabelled.headers['content-type']).toBe('image/jpeg');
    const refused = ['/picture/logo.svg', '/images/icons/search.svg', '/picture/page.png', '/picture/svg-labelled.png', '/picture/page-labelled.png', '/fabric-library.html', '/images/missing.png'];
    for (const path of refused) {
      const res = await get(path);
      expect(res.statusCode, path).toBe(404);
      expect(res.headers['content-type'], path).toMatch(/^application\/json/);
      expect(res.headers['cache-control'], path).toBe('no-store');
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
    // The production rules: https only, no private addresses, 10 s for the whole fetch, 5 MB at most.
    expect(pictureFetchOptions(cfg)).toMatchObject({ allowPrivate: false, requireHttps: true, timeoutMs: 10_000, maxBytes: 5_000_000 });
    const port = new URL(site.url).port;
    expect(await blockedReason(fetchPicture(cfg, `https://127.0.0.1:${port}/images/logo.png`))).toBe('private_address');
    expect(await blockedReason(fetchPicture(cfg, `https://localhost:${port}/images/logo.png`))).toBe('private_address');
    expect(await blockedReason(fetchPicture(cfg, `${site.url}/images/logo.png`))).toBe('https_required');
    const { rt, b } = await approverApp(env);
    expect((await b.get(picturePath(rt.cfg.tokenSecret, `https://127.0.0.1:${port}/images/logo.png`))).statusCode).toBe(404);
  });

  it('refuses an SVG or a page that the website labels image/png', async () => {
    const cfg = loadConfig(testEnv(localSite()));
    for (const path of ['/picture/svg-labelled.png', '/picture/page-labelled.png']) {
      const err = await fetchPicture(cfg, `${site.url}${path}`).catch((e: unknown) => e);
      expect(err, path).toBeInstanceOf(PictureError);
      expect((err as PictureError).reason, path).toBe('not_a_picture');
    }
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

describe('picture types from the bytes', () => {
  const ascii = (text: string) => Buffer.from(text, 'latin1');
  /** An ftyp box with these brands, then a few more bytes. */
  const ftyp = (major: string, compatible: string[]) => {
    const size = 16 + 4 * compatible.length;
    const box = Buffer.alloc(size + 8);
    box.writeUInt32BE(size, 0);
    box.write(`ftyp${major}\0\0\0\0${compatible.join('')}`, 4, 'latin1');
    return box;
  };

  it('knows JPEG, PNG, GIF, WebP and AVIF, and nothing else', () => {
    expect(pictureTypeOf(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]))).toBe('image/jpeg');
    expect(pictureTypeOf(readFileSync(join(SITE_ROOT, 'images/fabric-library.png')))).toBe('image/png');
    expect(pictureTypeOf(readFileSync(join(SITE_ROOT, 'images/t.gif')))).toBe('image/gif');
    expect(pictureTypeOf(readFileSync(join(SITE_ROOT, 'email/swatches.webp')))).toBe('image/webp');
    expect(pictureTypeOf(ftyp('avif', ['mif1', 'miaf']))).toBe('image/avif');
    expect(pictureTypeOf(ftyp('mif1', ['miaf', 'avif']))).toBe('image/avif');
    expect(pictureTypeOf(ftyp('avis', []))).toBe('image/avif');
    expect(pictureTypeOf(ftyp('isom', ['mp41']))).toBeNull(); // a video
    expect(pictureTypeOf(ascii('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(pictureTypeOf(ascii('<?xml version="1.0"?><svg/>'))).toBeNull();
    expect(pictureTypeOf(ascii('<!doctype html><script>alert(1)</script>'))).toBeNull();
    expect(pictureTypeOf(ascii('RIFF\0\0\0\0WAVE'))).toBeNull();
    expect(pictureTypeOf(Buffer.alloc(0))).toBeNull();
  });
});

describe('fetching pictures a few at a time', () => {
  it('runs at most the set number at once, queues the rest and refuses past the queue', async () => {
    const limiter = new TurnLimiter(2, 2);
    let running = 0;
    let most = 0;
    const releases: Array<() => void> = [];
    const job = () =>
      limiter.run(async () => {
        running++;
        most = Math.max(most, running);
        await new Promise<void>((resolve) => releases.push(resolve));
        running--;
        return 'done';
      });
    const jobs = [job(), job(), job(), job()];
    const refused = await job().catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(PictureError);
    expect((refused as PictureError).reason).toBe('busy');
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    await settle();
    expect(running).toBe(2);
    while (releases.length > 0 || running > 0) {
      releases.shift()?.();
      await settle();
    }
    expect(await Promise.all(jobs)).toEqual(['done', 'done', 'done', 'done']);
    expect(most).toBe(2);
    // A job that fails gives its place back too.
    await expect(limiter.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(await limiter.run(async () => 'again')).toBe('again');
  });

  it('frees a place once, however often its free function is called', async () => {
    const limiter = new TurnLimiter(1, 1);
    const free = await limiter.acquire();
    let second = false;
    const waiting = limiter.acquire().then((f) => {
      second = true;
      return f;
    });
    free();
    free();
    const freeSecond = await waiting;
    expect(second).toBe(true);
    // The place went to the second; a third must still wait.
    let third = false;
    const thirdWaiting = limiter.acquire().then((f) => {
      third = true;
      return f;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(third).toBe(false);
    freeSecond();
    (await thirdWaiting)();
    expect(third).toBe(true);
  });
});
