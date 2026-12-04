import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FetchBlockedError, isPrivateAddress, safeFetch, type SafeFetchOptions } from '../src/site/safe-fetch.js';
import { SITE_ROOT, startSiteServer, type SiteServer } from './helpers/site-server.js';

let site: SiteServer;
const fabricPage = readFileSync(join(SITE_ROOT, 'fabric-library.html'));

/** Options for the local test site: 127.0.0.1 is allowed only because allowPrivate is on. */
function local(extra: Partial<SafeFetchOptions> = {}): SafeFetchOptions {
  return { allowedHosts: ['127.0.0.1'], allowPrivate: true, requireHttps: false, ...extra };
}

async function blockedReason(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof FetchBlockedError) return err.reason;
    throw err;
  }
  throw new Error('expected the fetch to be refused');
}

beforeAll(async () => {
  site = await startSiteServer();
});

afterAll(async () => {
  await site.close();
});

describe('safeFetch on the local test site', () => {
  it('fetches a page and reports status, type, headers and the final URL', async () => {
    const url = `${site.url}/fabric-library.html`;
    const res = await safeFetch(url, local());
    expect(res.status).toBe(200);
    expect(res.url).toBe(url);
    expect(res.finalUrl).toBe(url);
    expect(res.contentType).toBe('text/html; charset=utf-8');
    expect(res.headers['content-length']).toBe(String(fabricPage.length));
    expect(res.body.equals(fabricPage)).toBe(true);
  });

  it('identifies itself and asks for compressed responses', async () => {
    const res = await safeFetch(`${site.url}/headers`, local({ accept: 'text/html' }));
    const headers = JSON.parse(res.body.toString('utf8')) as Record<string, string>;
    expect(headers['user-agent']).toBe('emailagent/0.1');
    expect(headers.accept).toBe('text/html');
    expect(headers['accept-encoding']).toBe('gzip, deflate, br');
  });

  it('returns other statuses instead of throwing', async () => {
    const res = await safeFetch(`${site.url}/missing-page`, local());
    expect(res.status).toBe(404);
  });

  it('sends HEAD requests without reading a body', async () => {
    const res = await safeFetch(`${site.url}/email/fabric-grid.png`, local({ method: 'HEAD' }));
    expect(res.status).toBe(200);
    expect(res.contentType).toBe('image/png');
    expect(res.body.length).toBe(0);
  });

  it('follows a redirect on an allowed host', async () => {
    const res = await safeFetch(`${site.url}/redirect-local`, local());
    expect(res.status).toBe(200);
    expect(res.url).toBe(`${site.url}/redirect-local`);
    expect(res.finalUrl).toBe(`${site.url}/fabric-library.html`);
    expect(res.body.equals(fabricPage)).toBe(true);
  });

  it('resolves host names through its own lookup', async () => {
    const port = new URL(site.url).port;
    const res = await safeFetch(`http://localhost:${port}/index.html`, local({ allowedHosts: ['localhost'] }));
    expect(res.status).toBe(200);
  });
});

describe('safeFetch refusals', () => {
  it('refuses 127.0.0.1 when private addresses are not allowed', async () => {
    expect(await blockedReason(safeFetch(`${site.url}/fabric-library.html`, local({ allowPrivate: false })))).toBe('private_address');
  });

  it('refuses a host name that resolves to a private address', async () => {
    const port = new URL(site.url).port;
    const opts = local({ allowPrivate: false, allowedHosts: ['localhost'] });
    expect(await blockedReason(safeFetch(`http://localhost:${port}/`, opts))).toBe('private_address');
  });

  it('refuses a redirect to a host that is not on the allow list', async () => {
    expect(await blockedReason(safeFetch(`${site.url}/redirect-external`, local()))).toBe('host_not_allowed');
  });

  it('stops after too many redirects', async () => {
    expect(await blockedReason(safeFetch(`${site.url}/redirect-loop`, local()))).toBe('too_many_redirects');
    expect(await blockedReason(safeFetch(`${site.url}/redirect-local`, local({ maxRedirects: 0 })))).toBe('too_many_redirects');
  });

  it('refuses hosts off the list, other schemes, http when https is required, and credentials', async () => {
    expect(await blockedReason(safeFetch('https://evil.example.net/', local()))).toBe('host_not_allowed');
    expect(await blockedReason(safeFetch('https://www.example.com.evil.example.net/', local({ allowedHosts: ['www.example.com'] })))).toBe('host_not_allowed');
    expect(await blockedReason(safeFetch('ftp://127.0.0.1/file', local()))).toBe('bad_scheme');
    expect(await blockedReason(safeFetch('file:///etc/passwd', local()))).toBe('bad_scheme');
    expect(await blockedReason(safeFetch(`${site.url}/`, local({ requireHttps: true })))).toBe('https_required');
    const withPassword = site.url.replace('http://', 'http://user:secret@');
    expect(await blockedReason(safeFetch(`${withPassword}/`, local()))).toBe('credentials');
    expect(await blockedReason(safeFetch('not a url', local()))).toBe('bad_url');
  });

  it('refuses private IP literals however they are written', async () => {
    const opts = local({ allowPrivate: false, allowedHosts: ['127.0.0.1', '[::1]', '169.254.169.254', '[::ffff:7f00:1]', '0.0.0.0'] });
    expect(await blockedReason(safeFetch('http://2130706433/', opts))).toBe('private_address'); // 127.0.0.1 as a number
    expect(await blockedReason(safeFetch('http://[::1]/', opts))).toBe('private_address');
    expect(await blockedReason(safeFetch('http://169.254.169.254/latest/meta-data/', opts))).toBe('private_address');
    expect(await blockedReason(safeFetch('http://[::ffff:127.0.0.1]/', opts))).toBe('private_address');
    expect(await blockedReason(safeFetch('http://0/', opts))).toBe('private_address');
  });
});

describe('safeFetch limits', () => {
  it('stops a body that grows past maxBytes while streaming', async () => {
    expect(await blockedReason(safeFetch(`${site.url}/big`, local()))).toBe('too_big');
  });

  it('refuses a declared Content-Length above maxBytes', async () => {
    expect(await blockedReason(safeFetch(`${site.url}/fabric-library.html`, local({ maxBytes: 100 })))).toBe('too_big');
  });

  it('decompresses gzip, deflate (zlib and raw) and brotli', async () => {
    for (const route of ['/gzip', '/deflate', '/deflate-raw', '/br']) {
      const res = await safeFetch(`${site.url}${route}`, local());
      expect(res.body.equals(fabricPage), route).toBe(true);
      expect(res.headers['content-encoding']).toBeTruthy();
    }
  });

  it('counts the bytes after decompression, so a zip bomb is stopped', async () => {
    expect(await blockedReason(safeFetch(`${site.url}/gzip-bomb`, local()))).toBe('too_big');
    // The compressed fabric page is small, but the decoded page is not.
    expect(await blockedReason(safeFetch(`${site.url}/gzip`, local({ maxBytes: fabricPage.length - 1 })))).toBe('too_big');
  });

  it('times out a slow server', async () => {
    const started = Date.now();
    await expect(safeFetch(`${site.url}/slow`, local({ timeoutMs: 300 }))).rejects.toThrow(/timed out after 300 ms/);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it('rejects bad options', async () => {
    await expect(safeFetch(`${site.url}/`, local({ timeoutMs: 0 }))).rejects.toThrow(RangeError);
    await expect(safeFetch(`${site.url}/`, local({ maxBytes: -1 }))).rejects.toThrow(RangeError);
  });
});

describe('isPrivateAddress', () => {
  const privateAddresses = [
    '0.0.0.0', '0.1.2.3', '10.0.0.1', '10.255.255.255', '100.64.0.1', '100.127.255.254', '127.0.0.1', '127.8.9.10',
    '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.8', '192.0.2.10', '192.168.1.1', '198.18.0.1',
    '198.19.255.255', '198.51.100.7', '203.0.113.9', '224.0.0.1', '239.255.255.250', '240.0.0.1', '255.255.255.255',
    '::', '::1', '[::1]', 'fc00::1', 'fd12:3456:789a::1', 'fe80::1', 'fe80::1%en0', 'ff02::1', '2001:db8::1',
    '64:ff9b::7f00:1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:169.254.169.254',
    '::127.0.0.1', '2002:7f00:1::1', '2001::1', 'fec0::1', '100::1',
    // Not IP addresses at all: refused rather than guessed.
    '', 'localhost', 'example.com', '127.1', '010.0.0.1', '1.2.3.256', '1::2::3', ':::1', '12345::1',
  ];
  const publicAddresses = [
    '1.1.1.1', '8.8.8.8', '93.184.215.14', '100.63.255.255', '100.128.0.0', '172.15.255.255', '172.32.0.0',
    '192.0.1.1', '192.169.0.1', '198.17.255.255', '198.20.0.0', '223.255.255.255',
    '2606:4700:4700::1111', '2001:4860:4860::8888', '2a00:1450:4001:80b::200e', '::ffff:8.8.8.8', '::ffff:808:808',
    '2002:808:808::1', '2400:cb00:2048:1::c629:d7a2',
  ];

  it.each(privateAddresses)('%s is private, reserved or not an address', (ip) => {
    expect(isPrivateAddress(ip)).toBe(true);
  });

  it.each(publicAddresses)('%s is public', (ip) => {
    expect(isPrivateAddress(ip)).toBe(false);
  });
});
