/**
 * A fake company website for tests, served from test/fixtures/site on 127.0.0.1 (random port).
 *
 * Static files are served with their content types (HEAD works too). A path without an extension
 * also finds "<path>.html", and /fabrics serves fabric-library.html, so the page paths used in
 * test/fixtures/features.yaml (/fabrics, /tech-pack, /consultants) all exist here.
 * In .xml files, {{ORIGIN}} is replaced with this server's address.
 *
 * Special routes:
 *   /redirect-external  302 to https://evil.example.net/
 *   /redirect-local     302 to /fabric-library.html
 *   /redirect-loop      302 to itself
 *   /big                5 MB body, sent in chunks without a Content-Length
 *   /slow               answers after 20 s (the timer is cleared on close)
 *   /gzip, /deflate, /deflate-raw, /br   the fabric page, compressed that way
 *   /gzip-bomb          10 MB of zeros, gzip-compressed to a few KB
 *   /headers            the request headers as JSON
 *   /charset/header     Latin-1 page with the charset in the Content-Type header
 *   /charset/meta       Latin-1 page with the charset only in <meta>
 *   /picture/big.png    6 MB sent as image/png in chunks without a Content-Length
 *   /picture/logo.svg   an SVG picture (image/svg+xml)
 *   /picture/page.png   an HTML page at a picture's address (text/html)
 *   /picture/svg-labelled.png, /picture/page-labelled.png   an SVG and a page, both labelled image/png
 *   /picture/jpeg-labelled.png   a real JPEG labelled image/png
 */
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, deflateRawSync, deflateSync, gzipSync } from 'node:zlib';

export const SITE_ROOT = fileURLToPath(new URL('../fixtures/site/', import.meta.url));

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

const ALIASES: Record<string, string> = { '/': '/index.html', '/fabrics': '/fabric-library.html' };

const LATIN1_PAGE = '<!doctype html><title>Café</title><main><p>Crème brûlée and café au lait for the crew.</p></main>';

export interface SiteServer {
  /** e.g. "http://127.0.0.1:54321" (no trailing slash) */
  url: string;
  close(): Promise<void>;
}

function send(req: IncomingMessage, res: ServerResponse, status: number, type: string, body: Buffer, extra: Record<string, string> = {}): void {
  res.writeHead(status, { 'content-type': type, 'content-length': String(body.length), ...extra });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(302, { location, 'content-type': 'text/plain; charset=utf-8' });
  res.end('Moved');
}

async function readStatic(pathname: string): Promise<{ path: string; body: Buffer } | null> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  const wanted = ALIASES[decoded] ?? decoded;
  const candidates = extname(wanted) === '' ? [wanted, `${wanted}.html`] : [wanted];
  for (const candidate of candidates) {
    const path = resolve(SITE_ROOT, `.${candidate}`);
    if (!path.startsWith(SITE_ROOT) && `${path}${sep}` !== SITE_ROOT) continue; // stay inside the site folder
    try {
      return { path, body: await readFile(path) };
    } catch {
      // try the next candidate
    }
  }
  return null;
}

/** Writes `total` bytes in chunks, respecting back-pressure, without a Content-Length. */
function sendBig(res: ServerResponse, total: number, type = 'text/html; charset=utf-8'): void {
  res.writeHead(200, { 'content-type': type });
  res.on('error', () => undefined);
  const chunk = Buffer.alloc(64 * 1024, 'a');
  let sent = 0;
  const pump = (): void => {
    while (sent < total) {
      if (res.destroyed) return;
      sent += chunk.length;
      if (!res.write(chunk)) {
        res.once('drain', pump);
        return;
      }
    }
    res.end();
  };
  pump();
}

export async function startSiteServer(): Promise<SiteServer> {
  const timers = new Set<NodeJS.Timeout>();
  let origin = '';

  const fabricPage = (): Promise<Buffer> => readFile(join(SITE_ROOT, 'fabric-library.html'));

  const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    switch (pathname) {
      case '/redirect-external':
        return redirect(res, 'https://evil.example.net/');
      case '/redirect-local':
        return redirect(res, '/fabric-library.html');
      case '/redirect-loop':
        return redirect(res, '/redirect-loop');
      case '/big':
        return sendBig(res, 5 * 1024 * 1024);
      case '/slow': {
        const timer = setTimeout(() => {
          timers.delete(timer);
          send(req, res, 200, 'text/html; charset=utf-8', Buffer.from('<p>Finally.</p>'));
        }, 20_000);
        timers.add(timer);
        res.on('close', () => {
          clearTimeout(timer);
          timers.delete(timer);
        });
        return;
      }
      case '/gzip':
        return send(req, res, 200, 'text/html; charset=utf-8', gzipSync(await fabricPage()), { 'content-encoding': 'gzip' });
      case '/deflate':
        return send(req, res, 200, 'text/html; charset=utf-8', deflateSync(await fabricPage()), { 'content-encoding': 'deflate' });
      case '/deflate-raw':
        return send(req, res, 200, 'text/html; charset=utf-8', deflateRawSync(await fabricPage()), { 'content-encoding': 'deflate' });
      case '/br':
        return send(req, res, 200, 'text/html; charset=utf-8', brotliCompressSync(await fabricPage()), { 'content-encoding': 'br' });
      case '/gzip-bomb':
        return send(req, res, 200, 'text/html; charset=utf-8', gzipSync(Buffer.alloc(10 * 1024 * 1024)), { 'content-encoding': 'gzip' });
      case '/headers':
        return send(req, res, 200, 'application/json', Buffer.from(JSON.stringify(req.headers)));
      case '/charset/header':
        return send(req, res, 200, 'text/html; charset=iso-8859-1', Buffer.from(LATIN1_PAGE, 'latin1'));
      case '/charset/meta':
        return send(req, res, 200, 'text/html', Buffer.from(`<meta charset="windows-1252">${LATIN1_PAGE}`, 'latin1'));
      case '/picture/big.png':
        return sendBig(res, 6 * 1024 * 1024, 'image/png');
      case '/picture/logo.svg':
        return send(req, res, 200, 'image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
      case '/picture/page.png':
        return send(req, res, 200, 'text/html; charset=utf-8', await fabricPage());
      case '/picture/svg-labelled.png':
        return send(req, res, 200, 'image/png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'));
      case '/picture/page-labelled.png':
        return send(req, res, 200, 'image/png', await fabricPage());
      case '/picture/jpeg-labelled.png':
        return send(req, res, 200, 'image/png', await readFile(join(SITE_ROOT, 'images/tech-pack.jpg')));
      default:
        break;
    }
    const file = await readStatic(pathname);
    if (!file) return send(req, res, 404, 'text/plain; charset=utf-8', Buffer.from('Not found'));
    const ext = extname(file.path).toLowerCase();
    const body = ext === '.xml' ? Buffer.from(file.body.toString('utf8').replaceAll('{{ORIGIN}}', origin)) : file.body;
    send(req, res, 200, CONTENT_TYPES[ext] ?? 'application/octet-stream', body);
  };

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
  });
  await new Promise<void>((resolveListen, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolveListen());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('The site server has no port');
  origin = `http://127.0.0.1:${address.port}`;

  return {
    url: origin,
    close: async () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      server.closeAllConnections();
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    },
  };
}
