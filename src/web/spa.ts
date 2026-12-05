/**
 * Serves the app (built into dist/ui by ui/build.mjs): hashed assets cached for a year, the
 * service worker, icons, the manifest with the company's name and colour, the logo, and
 * index.html for every app page (the router in the browser takes it from there).
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Runtime } from '../runtime.js';

/** Both src/web (tsx) and dist/web (built) sit two folders below the project root. */
export const DEFAULT_UI_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../dist/ui');

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

/** Paths the app never takes over: the API, the version 1 token pages, OAuth and MCP. */
const NOT_APP = /^\/(api|approve|u|c|webhooks|admin|oauth|\.well-known|mcp|health)(\/|$)/;

const appRequests = new WeakSet<FastifyRequest>();

/** True for answers that get the app's security headers (rather than the version 1 pages' headers). */
export function isAppRequest(request: FastifyRequest): boolean {
  return appRequests.has(request) || (request.routeOptions.url ?? request.url).startsWith('/api/');
}

export function registerSpa(app: FastifyInstance, rt: Runtime, uiDir: string = DEFAULT_UI_DIR): void {
  app.get('/assets/*', async (request, reply) => {
    appRequests.add(request);
    const file = safeJoin(join(uiDir, 'assets'), (request.params as Record<string, string>)['*'] ?? '');
    if (!file) return notFound(reply);
    // Names carry a content hash, so a new build never reuses a cached file.
    reply.header('Cache-Control', 'public, max-age=31536000, immutable');
    return sendFile(reply, file);
  });

  app.get('/manifest.webmanifest', async (request, reply) => {
    appRequests.add(request);
    return reply.type('application/manifest+json').send(JSON.stringify(manifest(rt)));
  });

  app.get('/brand/logo', async (request, reply) => {
    appRequests.add(request);
    const name = rt.cfg.app.logoFile;
    const file = name ? safeJoin(rt.dataDir, name) : null;
    if (!file || !existsSync(file)) return notFound(reply);
    reply.header('Cache-Control', 'public, max-age=86400');
    return reply.type(name?.endsWith('.png') ? 'image/png' : 'image/jpeg').send(readFileSync(file));
  });

  // Root files of the build: the service worker, icons, favicon.
  app.get('/sw.js', async (request, reply) => {
    appRequests.add(request);
    reply.header('Service-Worker-Allowed', '/');
    return sendFile(reply, join(uiDir, 'sw.js'));
  });
  app.get('/icons/*', async (request, reply) => {
    appRequests.add(request);
    const file = safeJoin(join(uiDir, 'icons'), (request.params as Record<string, string>)['*'] ?? '');
    return file ? sendFile(reply, file) : notFound(reply);
  });
  for (const name of ['favicon.svg', 'favicon.ico', 'robots.txt']) {
    app.get(`/${name}`, async (request, reply) => {
      appRequests.add(request);
      return sendFile(reply, join(uiDir, name));
    });
  }
  app.get('/demo/*', async (request, reply) => {
    appRequests.add(request);
    const file = safeJoin(join(uiDir, 'demo'), (request.params as Record<string, string>)['*'] ?? '');
    return file ? sendFile(reply, file) : notFound(reply);
  });
}

/**
 * The app page for a browser asking for HTML on a path the app owns; null when this request is
 * not the app's (the caller answers 404 as before).
 */
export function serveAppPage(request: FastifyRequest, reply: FastifyReply, uiDir: string = DEFAULT_UI_DIR): FastifyReply | null {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const path = request.url.split('?')[0] ?? '/';
  if (NOT_APP.test(path)) return null;
  const accept = String(request.headers.accept ?? '');
  if (!accept.includes('text/html')) return null;
  appRequests.add(request);
  const index = join(uiDir, 'index.html');
  if (!existsSync(index)) return reply.code(503).type('text/html; charset=utf-8').send(NOT_BUILT);
  return reply.code(200).type('text/html; charset=utf-8').send(readFileSync(index));
}

export function markAppRequest(request: FastifyRequest): void {
  appRequests.add(request);
}

function manifest(rt: Runtime): Record<string, unknown> {
  return {
    name: `${rt.cfg.platform.name} outreach`,
    short_name: 'Outreach',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: rt.cfg.app.brandColour,
    icons: [
      { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
      { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
      { src: '/icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}

/** A path inside `root`, or null when the request tries to leave it ("../"). */
function safeJoin(root: string, relative: string): string | null {
  if (relative.includes('\0')) return null;
  const full = normalize(join(root, relative));
  return full.startsWith(normalize(root) + sep) ? full : null;
}

function sendFile(reply: FastifyReply, file: string): FastifyReply {
  if (!existsSync(file) || !statSync(file).isFile()) return notFound(reply);
  return reply.type(TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream').send(readFileSync(file));
}

function notFound(reply: FastifyReply): FastifyReply {
  return reply.code(404).type('text/plain; charset=utf-8').send('Not found');
}

const NOT_BUILT = `<!DOCTYPE html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Outreach</title></head>
<body><main><h1>The app is not built yet</h1>
<p>Run <code>npm run build</code> (or <code>npm start</code>, which builds it), then reload this page.</p></main></body></html>`;
