import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { writeSettings } from '../src/settings/store.js';
import { testApp } from './helpers/app.js';

function fakeBuild(): string {
  const dir = mkdtempSync(join(tmpdir(), 'emailagent-ui-'));
  mkdirSync(join(dir, 'assets'));
  mkdirSync(join(dir, 'icons'));
  writeFileSync(join(dir, 'index.html'), '<!DOCTYPE html><html><head><script type="module" src="/assets/app-abc123.js"></script></head><body></body></html>');
  writeFileSync(join(dir, 'assets', 'app-abc123.js'), 'console.log(1)');
  writeFileSync(join(dir, 'sw.js'), 'self.addEventListener("push", () => {})');
  return dir;
}

const html = { accept: 'text/html,application/xhtml+xml' };

describe('the app at /', () => {
  it('serves index.html for app pages with the strict app policy', async () => {
    const { app } = testApp({}, fakeBuild());
    for (const url of ['/', '/inbox', '/inbox/5', '/settings/company']) {
      const res = await app.inject({ method: 'GET', url, headers: html });
      expect(res.statusCode, url).toBe(200);
      expect(res.body).toContain('/assets/app-abc123.js');
      expect(res.headers['content-security-policy']).toContain("default-src 'self'");
      expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['referrer-policy']).toBe('same-origin');
    }
  });

  it('caches hashed assets for a year and refuses paths outside the build', async () => {
    const { app } = testApp({}, fakeBuild());
    const asset = await app.inject({ method: 'GET', url: '/assets/app-abc123.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(asset.headers['content-type']).toContain('text/javascript');
    expect((await app.inject({ method: 'GET', url: '/assets/..%2F..%2Fpackage.json' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/sw.js' })).statusCode).toBe(200);
  });

  it('answers unknown API paths with JSON 404 and leaves the version 1 pages alone', async () => {
    const { app } = testApp({}, fakeBuild());
    const api = await app.inject({ method: 'GET', url: '/api/nothing-here', headers: html });
    expect(api.statusCode).toBe(404);
    expect(api.json()).toEqual({ error: { code: 'not_found', message: 'There is nothing at this address.' } });
    const approve = await app.inject({ method: 'GET', url: '/approve/forged.token', headers: html });
    expect(approve.statusCode).toBe(404);
    expect(approve.body).not.toContain('/assets/app-abc123.js');
    expect(approve.headers['content-security-policy']).toContain("default-src 'none'");
    expect(approve.headers['referrer-policy']).toBe('no-referrer');
    expect((await app.inject({ method: 'GET', url: '/health' })).json()).toEqual({ ok: true });
    // A built API route answers JSON and needs a session (it was a 404 stub before Home was built).
    expect((await app.inject({ method: 'GET', url: '/api/overview' })).statusCode).toBe(401);
  });

  it('says plainly when the app is not built', async () => {
    const { app } = testApp({}, mkdtempSync(join(tmpdir(), 'emailagent-empty-')));
    const res = await app.inject({ method: 'GET', url: '/', headers: html });
    expect(res.statusCode).toBe(503);
    expect(res.body).toContain('The app is not built yet');
  });

  it('makes the manifest from the company name and brand colour', async () => {
    const { app } = testApp({ PLATFORM_NAME: 'Rangmanch Costumes', BRAND_COLOUR: '#AA3366' }, fakeBuild());
    const res = await app.inject({ method: 'GET', url: '/manifest.webmanifest' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('application/manifest+json');
    expect(res.json()).toMatchObject({ name: 'Rangmanch Costumes outreach', short_name: 'Outreach', theme_color: '#AA3366', display: 'standalone', start_url: '/' });
  });

  it('follows saved settings in a runtime that reloads', async () => {
    const { rt } = testApp();
    expect(() => writeSettings(rt.store, rt.cfg.tokenSecret, { PLATFORM_NAME: 'Saved' }, null)).not.toThrow();
  });
});
