/**
 * The only way the reader talks to the network.
 *
 * - Only http: and https: (https only when `requireHttps`), never with a user name or password.
 * - Only hosts on the allow list, checked again on every redirect hop.
 * - Never a private or reserved address (unless `allowPrivate`, for local testing): host names
 *   are resolved by our own `lookup`, every address is checked, and the socket connects to
 *   one of those checked addresses, so DNS rebinding cannot slip past the check.
 * - One timer for the whole request, redirects and body included.
 * - A byte cap on the body, counted both on the wire and after gzip/deflate/br decoding.
 */
import { lookup as dnsLookup } from 'node:dns';
import { request as httpRequest, type ClientRequest, type IncomingHttpHeaders, type IncomingMessage, type RequestOptions } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type { Transform } from 'node:stream';
import { constants as zlibConstants, createBrotliDecompress, createGunzip, createInflate, createInflateRaw } from 'node:zlib';
import { hostAllowed } from '../util/urls.js';

export interface SafeFetchOptions {
  allowedHosts: readonly string[]; // exact or "*.domain"; checked on every redirect hop
  allowPrivate: boolean; // false: refuse loopback/private/link-local/CGNAT/metadata IPs (v4 and v6, incl. IPv4-mapped)
  requireHttps: boolean;
  method?: 'GET' | 'HEAD'; // default GET
  timeoutMs?: number; // default 15000, whole request
  maxBytes?: number; // default 3_000_000 after decompression
  maxRedirects?: number; // default 5
  accept?: string;
}

export interface SafeFetchResult {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  headers: Record<string, string>;
  body: Buffer;
}

/** A request we refused on purpose: host not allowed, private address, too big, bad scheme… */
export class FetchBlockedError extends Error {
  readonly reason: string;

  constructor(reason: string, message?: string) {
    super(message ?? reason);
    this.name = 'FetchBlockedError';
    this.reason = reason;
  }
}

export const USER_AGENT = 'emailagent/0.1';
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BYTES = 3_000_000;
const DEFAULT_MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DECODED_ENCODINGS = new Set(['gzip', 'x-gzip', 'deflate', 'br']);

// ---------------------------------------------------------------------------
// Private and reserved addresses
// ---------------------------------------------------------------------------

/** IPv4 ranges that must never be fetched: [network, prefix length]. */
const BLOCKED_V4: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // carrier-grade NAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local, including cloud metadata (169.254.169.254)
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // documentation
  ['192.88.99.0', 24], // old 6to4 relays
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // documentation
  ['203.0.113.0', 24], // documentation
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved
  ['255.255.255.255', 32], // broadcast
];

/** IPv6 ranges that must never be fetched. IPv4-mapped (::ffff:a.b.c.d) and 6to4 are checked as IPv4. */
const BLOCKED_V6: ReadonlyArray<readonly [string, number]> = [
  ['::', 128], // unspecified
  ['::1', 128], // loopback
  ['::', 96], // IPv4-compatible (deprecated)
  ['64:ff9b::', 96], // NAT64
  ['64:ff9b:1::', 48], // local NAT64
  ['100::', 64], // discard
  ['2001::', 23], // IETF protocol assignments, including Teredo
  ['2001:db8::', 32], // documentation
  ['3fff::', 20], // documentation
  ['fc00::', 7], // unique local
  ['fe80::', 10], // link-local
  ['fec0::', 10], // old site-local
  ['ff00::', 8], // multicast
];

function parseIPv4(text: string): number | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    // Leading zeros are refused: some systems read them as octal.
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    value = value * 256 + n;
  }
  return value;
}

function parseHexGroups(text: string): number[] | null {
  if (text === '') return [];
  const groups: number[] = [];
  for (const part of text.split(':')) {
    if (!/^[0-9a-f]{1,4}$/i.test(part)) return null;
    groups.push(Number.parseInt(part, 16));
  }
  return groups;
}

/** Parses an IPv6 address into eight 16-bit groups, or null. */
function parseIPv6(text: string): number[] | null {
  if (!text.includes(':')) return null;
  let head = text;
  const tail: number[] = [];
  const lastColon = text.lastIndexOf(':');
  const last = text.slice(lastColon + 1);
  if (last.includes('.')) {
    // Embedded IPv4 in the last 32 bits, e.g. ::ffff:192.168.0.1
    const v4 = parseIPv4(last);
    if (v4 === null) return null;
    tail.push(Math.floor(v4 / 65536), v4 % 65536);
    head = text.slice(0, lastColon + 1);
    if (!head.endsWith('::')) head = head.slice(0, -1);
  }
  const halves = head.split('::');
  if (halves.length > 2) return null;
  const left = parseHexGroups(halves[0] ?? '');
  const right = halves.length === 2 ? parseHexGroups(halves[1] ?? '') : [];
  if (!left || !right) return null;
  const count = left.length + right.length + tail.length;
  if (halves.length === 1) return count === 8 ? [...left, ...tail] : null;
  if (count > 7) return null;
  return [...left, ...new Array<number>(8 - count).fill(0), ...right, ...tail];
}

function v6ToBigInt(groups: readonly number[]): bigint {
  return groups.reduce((acc, g) => (acc << 16n) | BigInt(g), 0n);
}

function inV4Range(ip: number, network: number, prefix: number): boolean {
  const size = 2 ** (32 - prefix);
  return Math.floor(ip / size) === Math.floor(network / size);
}

function inV6Range(ip: bigint, network: bigint, prefix: number): boolean {
  const shift = BigInt(128 - prefix);
  return ip >> shift === network >> shift;
}

const BLOCKED_V4_NUMERIC = BLOCKED_V4.map(([net, prefix]) => [parseIPv4(net) ?? 0, prefix] as const);
const BLOCKED_V6_NUMERIC = BLOCKED_V6.map(([net, prefix]) => [v6ToBigInt(parseIPv6(net) ?? []), prefix] as const);

function isPrivateV4(ip: number): boolean {
  return BLOCKED_V4_NUMERIC.some(([net, prefix]) => inV4Range(ip, net, prefix));
}

function isPrivateV6(groups: readonly number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  // ::ffff:a.b.c.d reaches the IPv4 address a.b.c.d.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPrivateV4(g6 * 65536 + g7);
  }
  // 6to4 (2002::/16) carries an IPv4 address in its next 32 bits.
  if (g0 === 0x2002) return isPrivateV4(g1 * 65536 + g2);
  const value = v6ToBigInt(groups);
  if (BLOCKED_V6_NUMERIC.some(([net, prefix]) => inV6Range(value, net, prefix))) return true;
  // Everything outside 2000::/3 (global unicast) is reserved or not routable on the internet.
  return (g0 & 0xe000) !== 0x2000;
}

/**
 * True for loopback, private, link-local, carrier-grade NAT, documentation, multicast and other
 * reserved IPv4 and IPv6 addresses. Anything that is not an IP address counts as private (fail closed).
 */
export function isPrivateAddress(ip: string): boolean {
  if (typeof ip !== 'string') return true;
  const text = ip.trim().replace(/^\[(.*)\]$/, '$1').replace(/%.*$/, '');
  const v4 = parseIPv4(text);
  if (v4 !== null) return isPrivateV4(v4);
  const v6 = parseIPv6(text);
  if (v6 !== null) return isPrivateV6(v6);
  return true;
}

// ---------------------------------------------------------------------------
// Options and URL checks
// ---------------------------------------------------------------------------

interface Settings {
  allowedHosts: readonly string[];
  allowPrivate: boolean;
  requireHttps: boolean;
  method: 'GET' | 'HEAD';
  timeoutMs: number;
  maxBytes: number;
  maxRedirects: number;
  accept: string;
}

function settingsFrom(opts: SafeFetchOptions): Settings {
  const method = opts.method ?? 'GET';
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
  const maxRedirects = opts.maxRedirects ?? DEFAULT_MAX_REDIRECTS;
  if (!Array.isArray(opts.allowedHosts)) throw new TypeError('allowedHosts must be a list of host names');
  if (method !== 'GET' && method !== 'HEAD') throw new RangeError('method must be GET or HEAD');
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new RangeError('timeoutMs must be a positive number');
  if (!Number.isInteger(maxBytes) || maxBytes <= 0) throw new RangeError('maxBytes must be a positive whole number');
  if (!Number.isInteger(maxRedirects) || maxRedirects < 0) throw new RangeError('maxRedirects must be a whole number, 0 or more');
  return {
    allowedHosts: opts.allowedHosts,
    allowPrivate: opts.allowPrivate === true,
    requireHttps: opts.requireHttps !== false,
    method,
    timeoutMs,
    maxBytes,
    maxRedirects,
    accept: opts.accept?.trim() || '*/*',
  };
}

/** Host as Node's http module wants it: IPv6 literals without brackets. */
function bareHost(hostname: string): string {
  return hostname.replace(/^\[(.*)\]$/, '$1');
}

/** Checks one URL (the first or a redirect target) before any connection is made. */
function checkTarget(raw: string, s: Settings): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new FetchBlockedError('bad_url', 'Not a valid absolute URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new FetchBlockedError('bad_scheme', `Only http and https addresses can be fetched, not ${url.protocol}`);
  }
  if (s.requireHttps && url.protocol !== 'https:') {
    throw new FetchBlockedError('https_required', `Only https addresses can be fetched (got ${url.host})`);
  }
  if (url.username || url.password) {
    throw new FetchBlockedError('credentials', 'Addresses with a user name or password are refused');
  }
  if (!hostAllowed(url.hostname, s.allowedHosts)) {
    throw new FetchBlockedError('host_not_allowed', `Host ${url.hostname} is not on the allowed list`);
  }
  const host = bareHost(url.hostname);
  // Node connects to an IP literal without calling `lookup`, so check it here.
  if (isIP(host) !== 0 && !s.allowPrivate && isPrivateAddress(host)) {
    throw new FetchBlockedError('private_address', `${host} is a private or reserved address`);
  }
  return url;
}

function resolveRedirect(location: string, base: URL): string {
  try {
    return new URL(location, base).href;
  } catch {
    throw new FetchBlockedError('bad_redirect', 'The server redirected to an address that is not valid');
  }
}

/**
 * DNS lookup that resolves every address of the host and refuses the host if any of them is
 * private or reserved. The socket then connects to one of the addresses checked here.
 */
function guardedLookup(allowPrivate: boolean): LookupFunction {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { all: true, family: options.family, hints: options.hints }, (err, addresses) => {
      if (err) {
        callback(err, '');
        return;
      }
      const first = addresses[0];
      if (!first) {
        callback(Object.assign(new Error(`No address found for ${hostname}`), { code: 'ENOTFOUND' }), '');
        return;
      }
      const bad = allowPrivate ? undefined : addresses.find((a) => isPrivateAddress(a.address));
      if (bad) {
        callback(new FetchBlockedError('private_address', `${hostname} resolves to ${bad.address}, a private or reserved address`), '');
        return;
      }
      if (options.all) callback(null, addresses);
      else callback(null, first.address, first.family);
    });
  };
}

// ---------------------------------------------------------------------------
// One request
// ---------------------------------------------------------------------------

interface Hop {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
  /** Set only for a redirect that should be followed. */
  location: string | null;
}

function timeoutError(ms: number): Error {
  return Object.assign(new Error(`The request timed out after ${ms} ms`), { code: 'ETIMEDOUT' });
}

function tooBig(maxBytes: number): FetchBlockedError {
  return new FetchBlockedError('too_big', `The response is larger than ${maxBytes} bytes`);
}

function flattenHeaders(raw: IncomingHttpHeaders): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    out[name] = Array.isArray(value) ? value.join(', ') : value;
  }
  return out;
}

/** "deflate" should be zlib-wrapped, but some servers send raw deflate; the first bytes tell. */
function looksLikeZlib(chunk: Buffer): boolean {
  if (chunk.length < 2) return true;
  const cmf = chunk.readUInt8(0);
  const flg = chunk.readUInt8(1);
  return (cmf & 0x0f) === 8 && cmf >> 4 <= 7 && (cmf * 256 + flg) % 31 === 0;
}

function createDecoder(coding: string, firstChunk: Buffer): Transform {
  // Like browsers, accept a stream that ends without the final block.
  const lenient = { flush: zlibConstants.Z_SYNC_FLUSH, finishFlush: zlibConstants.Z_SYNC_FLUSH };
  if (coding === 'gzip' || coding === 'x-gzip') return createGunzip(lenient);
  if (coding === 'br') return createBrotliDecompress();
  return looksLikeZlib(firstChunk) ? createInflate(lenient) : createInflateRaw(lenient);
}

/** Reads the body, decoding it if needed, and stops as soon as either count passes `maxBytes`. */
function readBody(res: IncomingMessage, contentEncoding: string, maxBytes: number): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const coding = contentEncoding.trim().toLowerCase();
    const identity = coding === '' || coding === 'identity';
    if (!identity && !DECODED_ENCODINGS.has(coding)) {
      res.destroy();
      reject(new Error(`Unsupported content encoding "${coding}"`));
      return;
    }
    const declared = Number(res.headers['content-length']);
    if (identity && Number.isFinite(declared) && declared > maxBytes) {
      res.destroy();
      reject(tooBig(maxBytes));
      return;
    }

    const chunks: Buffer[] = [];
    let wireBytes = 0;
    let bodyBytes = 0;
    let done = false;
    let decoder: Transform | null = null;

    const fail = (err: Error): void => {
      if (done) return;
      done = true;
      decoder?.destroy();
      res.destroy();
      reject(err);
    };
    const finish = (): void => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks, bodyBytes));
    };
    const keep = (chunk: Buffer): void => {
      if (done) return;
      bodyBytes += chunk.length;
      if (bodyBytes > maxBytes) {
        fail(tooBig(maxBytes));
        return;
      }
      chunks.push(chunk);
    };

    res.on('data', (chunk: Buffer) => {
      if (done) return;
      wireBytes += chunk.length;
      if (wireBytes > maxBytes) {
        fail(tooBig(maxBytes));
        return;
      }
      if (identity) {
        keep(chunk);
        return;
      }
      if (decoder === null) {
        const created = createDecoder(coding, chunk);
        created.on('data', keep);
        created.on('end', finish);
        created.on('error', (err: Error) => fail(new Error(`Could not decompress the response: ${err.message}`)));
        decoder = created;
      }
      decoder.write(chunk);
    });
    res.on('end', () => {
      if (decoder === null) finish();
      else decoder.end();
    });
    res.on('error', (err: Error) => fail(err));
    res.on('close', () => {
      if (!res.complete) fail(new Error('The connection closed before the whole response arrived'));
    });
  });
}

function requestOptions(target: URL, s: Settings): RequestOptions {
  return {
    protocol: target.protocol,
    hostname: bareHost(target.hostname),
    port: target.port === '' ? undefined : Number(target.port),
    path: `${target.pathname}${target.search}`,
    method: s.method,
    headers: {
      'user-agent': USER_AGENT,
      accept: s.accept,
      'accept-encoding': 'gzip, deflate, br',
    },
    // A fresh connection per hop: no socket reuse, so every hop goes through `lookup` again.
    agent: false,
    lookup: guardedLookup(s.allowPrivate),
  };
}

function fetchOnce(target: URL, s: Settings, deadline: number): Promise<Hop> {
  return new Promise<Hop>((resolve, reject) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      reject(timeoutError(s.timeoutMs));
      return;
    }
    const options = requestOptions(target, s);
    const req: ClientRequest = target.protocol === 'https:' ? httpsRequest(options) : httpRequest(options);
    let timer: NodeJS.Timeout | undefined;
    let settled = false;
    const settle = (err: Error | null, hop?: Hop): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.destroy(); // also closes the connection after a redirect or HEAD
      if (err) reject(err);
      else if (hop) resolve(hop);
    };
    timer = setTimeout(() => settle(timeoutError(s.timeoutMs)), remaining);

    req.on('error', (err: Error) => settle(err));
    req.on('response', (res: IncomingMessage) => {
      res.on('error', () => undefined); // reported through readBody or settle
      const status = res.statusCode ?? 0;
      const headers = flattenHeaders(res.headers);
      const location = REDIRECT_STATUSES.has(status) ? (headers.location ?? null) : null;
      if (location !== null || s.method === 'HEAD') {
        settle(null, { status, headers, body: Buffer.alloc(0), location });
        return;
      }
      readBody(res, headers['content-encoding'] ?? '', s.maxBytes).then(
        (body) => settle(null, { status, headers, body, location: null }),
        (err: unknown) => settle(err instanceof Error ? err : new Error(String(err))),
      );
    });
    req.end();
  });
}

/**
 * Fetches `url` under the rules above. Non-2xx answers are returned, not thrown; refused
 * requests throw FetchBlockedError; network failures and timeouts throw Error.
 */
export async function safeFetch(url: string, opts: SafeFetchOptions): Promise<SafeFetchResult> {
  const s = settingsFrom(opts);
  const deadline = Date.now() + s.timeoutMs;
  let target = checkTarget(url, s);
  for (let redirects = 0; ; redirects++) {
    const hop = await fetchOnce(target, s, deadline);
    if (hop.location === null) {
      return {
        url,
        finalUrl: target.href,
        status: hop.status,
        contentType: hop.headers['content-type'] ?? '',
        headers: hop.headers,
        body: hop.body,
      };
    }
    if (redirects >= s.maxRedirects) {
      throw new FetchBlockedError('too_many_redirects', `Stopped after ${s.maxRedirects} redirects`);
    }
    target = checkTarget(resolveRedirect(hop.location, target), s);
  }
}
