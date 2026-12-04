import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let out = '';

beforeAll(() => {
  out = mkdtempSync(join(tmpdir(), 'emailagent-ui-build-'));
  // --check makes the build itself fail when a file is missing, so a broken build fails here too.
  execFileSync(process.execPath, ['ui/build.mjs', '--out', out, '--check'], { cwd: ROOT, stdio: 'pipe' });
}, 120_000);

afterAll(() => {
  if (out) rmSync(out, { recursive: true, force: true });
});

function pngSize(path: string): [number, number] {
  const png = readFileSync(path);
  expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
  return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

describe('app build', () => {
  it('writes index.html pointing at hashed script and stylesheet files that exist', () => {
    const html = readFileSync(join(out, 'index.html'), 'utf8');
    const script = /<script type="module" src="\/(assets\/app-[A-Za-z0-9]+\.js)"><\/script>/.exec(html);
    const style = /<link rel="stylesheet" href="\/(assets\/app-[A-Za-z0-9]+\.css)">/.exec(html);
    expect(script?.[1]).toBeTruthy();
    expect(style?.[1]).toBeTruthy();
    expect(existsSync(join(out, script?.[1] ?? 'missing'))).toBe(true);
    expect(existsSync(join(out, style?.[1] ?? 'missing'))).toBe(true);
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest">');
  });

  it('loads nothing from other sites and has no inline script (the CSP forbids both)', () => {
    const html = readFileSync(join(out, 'index.html'), 'utf8');
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).not.toMatch(/src="\/\//);
    expect(html).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
    expect(html).not.toMatch(/\sstyle="/);
  });

  it('builds the service worker with the app shell baked in', () => {
    const sw = readFileSync(join(out, 'sw.js'), 'utf8');
    const html = readFileSync(join(out, 'index.html'), 'utf8');
    const script = /src="\/(assets\/app-[A-Za-z0-9]+\.js)"/.exec(html)?.[1] ?? 'missing';
    expect(sw).toContain(`/${script}`);
    expect(sw).not.toContain('__APP_SHELL__');
    expect(sw).toContain('/api/updates?unread=1&limit=3');
  });

  it('draws the home-screen icons at the right sizes and copies the favicon', () => {
    expect(pngSize(join(out, 'icons/icon-192.png'))).toEqual([192, 192]);
    expect(pngSize(join(out, 'icons/icon-512.png'))).toEqual([512, 512]);
    expect(pngSize(join(out, 'icons/icon-maskable-512.png'))).toEqual([512, 512]);
    expect(pngSize(join(out, 'icons/apple-touch-icon.png'))).toEqual([180, 180]);
    expect(readFileSync(join(out, 'favicon.svg'), 'utf8')).toContain('<svg');
  });

  it('bundles no web fonts or remote stylesheets', () => {
    const html = readFileSync(join(out, 'index.html'), 'utf8');
    const css = readFileSync(join(out, /href="\/(assets\/app-[A-Za-z0-9]+\.css)"/.exec(html)?.[1] ?? 'missing'), 'utf8');
    expect(css).not.toMatch(/@import|@font-face|url\(\s*["']?https?:/);
  });
});
