#!/usr/bin/env node
/**
 * Builds the app (ui/) into dist/ui:
 *   index.html            from ui/index.html, pointing at the hashed files below
 *   assets/app-<hash>.js  one bundle (Preact + every page), cached for a year by the server
 *   assets/app-<hash>.css one stylesheet
 *   sw.js                 the service worker (no hash: browsers look for it at a fixed address)
 *   icons/*.png           home-screen icons, drawn here with node:zlib so no image package is needed
 *   everything in ui/public/ (favicon, demo images)
 *
 * Usage: node ui/build.mjs [--out <dir>] [--check]
 *   --check  after building, verify the output and exit 1 when something is missing.
 */
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const UI_DIR = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(UI_DIR, '..');
const DEFAULT_OUT = join(ROOT, 'dist', 'ui');

/** Icon files the manifest and index.html point at. Keep in step with src/web/spa.ts. */
export const ICONS = [
  { file: 'icons/icon-192.png', size: 192, style: 'rounded' },
  { file: 'icons/icon-512.png', size: 512, style: 'rounded' },
  { file: 'icons/icon-maskable-512.png', size: 512, style: 'full' },
  { file: 'icons/apple-touch-icon.png', size: 180, style: 'full' },
];

export async function buildUi({ outDir = DEFAULT_OUT, minify = true } = {}) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, 'assets'), { recursive: true });

  const app = await build({
    absWorkingDir: ROOT,
    entryPoints: { app: join(UI_DIR, 'main.tsx') },
    bundle: true,
    format: 'esm',
    jsx: 'automatic',
    jsxImportSource: 'preact',
    minify,
    target: ['es2022', 'safari15'],
    entryNames: 'assets/[name]-[hash]',
    assetNames: 'assets/[name]-[hash]',
    outdir: outDir,
    metafile: true,
    legalComments: 'none',
    charset: 'utf8',
    logLevel: 'warning',
  });
  const outputs = Object.keys(app.metafile.outputs).map((p) => relative(outDir, resolve(ROOT, p)).split('\\').join('/'));
  const js = outputs.find((p) => p.startsWith('assets/app-') && p.endsWith('.js'));
  const css = outputs.find((p) => p.startsWith('assets/app-') && p.endsWith('.css'));
  if (!js || !css) throw new Error('The app bundle or its stylesheet is missing from the build output.');

  const template = readFileSync(join(UI_DIR, 'index.html'), 'utf8');
  const html = template
    .replace('<!-- app-css -->', `<link rel="stylesheet" href="/${css}">`)
    .replace('<!-- app-js -->', `<script type="module" src="/${js}"></script>`);
  writeFileSync(join(outDir, 'index.html'), html);

  const publicDir = join(UI_DIR, 'public');
  if (existsSync(publicDir)) cpSync(publicDir, outDir, { recursive: true });
  for (const icon of ICONS) {
    mkdirSync(dirname(join(outDir, icon.file)), { recursive: true });
    writeFileSync(join(outDir, icon.file), drawIcon(icon.size, icon.style));
  }

  // The service worker keeps the app shell for opening without a connection. The list is baked in
  // at build time, so a new build gets a new cache name and old files are dropped.
  const shell = ['/', `/${js}`, `/${css}`, '/favicon.svg', '/icons/icon-192.png'];
  const buildId = createHash('sha256').update(shell.join('\n')).digest('hex').slice(0, 12);
  await build({
    absWorkingDir: ROOT,
    entryPoints: [join(UI_DIR, 'sw.ts')],
    bundle: true,
    format: 'iife',
    minify,
    target: ['es2022', 'safari15'],
    outfile: join(outDir, 'sw.js'),
    define: { __APP_SHELL__: JSON.stringify(shell), __BUILD_ID__: JSON.stringify(buildId) },
    legalComments: 'none',
    logLevel: 'warning',
  });
  return { outDir, js, css, buildId };
}

/** Problems with a finished build, in plain words. Empty when all is well. */
export function checkBuild(outDir) {
  const problems = [];
  const indexPath = join(outDir, 'index.html');
  if (!existsSync(indexPath)) return ['index.html is missing'];
  const html = readFileSync(indexPath, 'utf8');
  const script = /<script type="module" src="\/(assets\/app-[A-Za-z0-9]+\.js)"><\/script>/.exec(html);
  const style = /<link rel="stylesheet" href="\/(assets\/app-[A-Za-z0-9]+\.css)">/.exec(html);
  if (!script || !existsSync(join(outDir, script[1]))) problems.push('index.html does not point at a hashed script that exists');
  if (!style || !existsSync(join(outDir, style[1]))) problems.push('index.html does not point at a hashed stylesheet that exists');
  if (/(?:https?:)?\/\/[a-z0-9.-]+\.[a-z]{2,}/i.test(html.replace(/http:\/\/www\.w3\.org\/2000\/svg/g, ''))) {
    problems.push('index.html loads something from another site');
  }
  if (!existsSync(join(outDir, 'sw.js'))) problems.push('sw.js is missing');
  for (const icon of ICONS) {
    const path = join(outDir, icon.file);
    if (!existsSync(path) || readFileSync(path).subarray(1, 4).toString('latin1') !== 'PNG') problems.push(`${icon.file} is missing`);
  }
  return problems;
}

// ---------------------------------------------------------------------------
// Icons: an envelope on a dark tile, drawn with signed distances for smooth edges.
// ---------------------------------------------------------------------------

function drawIcon(size, style) {
  const rgba = Buffer.alloc(size * size * 4);
  // The maskable icon may be cropped to a circle, so its mark stays inside the safe zone.
  const k = style === 'full' ? 0.8 : 1;
  const env = { cx: 0.5, cy: 0.5, hw: 0.25 * k, hh: 0.18 * k, r: 0.05 * k, sw: 0.042 * k };
  const flapY = env.cy + 0.035 * k;
  const inset = 0.03 * k;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size;
      const v = (y + 0.5) / size;
      const tile = style === 'full' ? -1 : sdRoundRect(u, v, 0.5, 0.5, 0.5, 0.5, 0.225);
      const bgAlpha = clamp01(0.5 - tile * size);
      if (bgAlpha <= 0) continue;
      // A gentle top-to-bottom gradient, ink to near-black.
      const shade = 1 - v;
      const bg = [Math.round(30 + 14 * shade), Math.round(29 + 12 * shade), Math.round(38 + 20 * shade)];
      const body = Math.abs(sdRoundRect(u, v, env.cx, env.cy, env.hw, env.hh, env.r)) - env.sw / 2;
      const left = sdSegment(u, v, env.cx - env.hw + inset, env.cy - env.hh + inset, env.cx, flapY) - env.sw / 2;
      const right = sdSegment(u, v, env.cx + env.hw - inset, env.cy - env.hh + inset, env.cx, flapY) - env.sw / 2;
      const ink = clamp01(0.5 - Math.min(body, left, right) * size);
      const i = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) rgba[i + c] = Math.round(bg[c] * (1 - ink) + 255 * ink);
      rgba[i + 3] = Math.round(255 * bgAlpha);
    }
  }
  return encodePng(size, size, rgba);
}

function clamp01(n) {
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

function sdRoundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - hw + r;
  const qy = Math.abs(py - cy) - hh + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function sdSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = clamp01((pax * bax + pay * bay) / (bax * bax + bay * bay));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let crc = 0xffffffff;
  for (const b of buf) crc = CRC_TABLE[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------

async function main(argv) {
  const outIndex = argv.indexOf('--out');
  const outDir = outIndex >= 0 && argv[outIndex + 1] ? resolve(argv[outIndex + 1]) : DEFAULT_OUT;
  const started = Date.now();
  const result = await buildUi({ outDir });
  if (argv.includes('--check')) {
    const problems = checkBuild(outDir);
    if (problems.length > 0) {
      process.stderr.write(`The app build has problems:\n- ${problems.join('\n- ')}\n`);
      process.exit(1);
    }
  }
  process.stderr.write(`App built in ${Date.now() - started} ms: ${outDir} (${result.js})\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((err) => {
    process.stderr.write(`The app could not be built: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
