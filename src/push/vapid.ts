/**
 * VAPID for Web Push (RFC 8292), with node:crypto only. The key pair is made on first use: the
 * public key (raw P-256 point, base64url) is a plain setting, the private key (the 32-byte scalar,
 * base64url, as other push tools write it) an encrypted secret. Pushes carry no payload, so no
 * message encryption is needed: the service worker fetches the newest updates itself.
 */
import { createPrivateKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import type { Runtime } from '../runtime.js';
import type { SettingKey } from '../settings/keys.js';
import { readSetting, writeSettings } from '../settings/store.js';

export interface VapidKeys {
  /** Uncompressed P-256 point (65 bytes), base64url: what the browser's subscribe() needs. */
  publicKey: string;
  privateKey: KeyObject;
}

const b64url = (data: Buffer | string): string => Buffer.from(data).toString('base64url');

/** A setting as the app sees it: the server's environment first, then the saved value. */
export function settingValue(rt: Runtime, key: SettingKey): string | null {
  const fromEnv = rt.env[key];
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv.trim();
  return readSetting(rt.store, rt.cfg.tokenSecret, key);
}

/** Builds the private key from the scalar and the public point, so both always belong together. */
export function keyFromParts(publicKey: string, privateScalar: string): KeyObject {
  const point = Buffer.from(publicKey, 'base64url');
  if (point.length !== 65 || point[0] !== 0x04) throw new Error('VAPID public key is not a P-256 point');
  return createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: privateScalar, x: b64url(point.subarray(1, 33)), y: b64url(point.subarray(33, 65)) },
    format: 'jwk',
  });
}

export function generateVapidKeys(): { publicKey: string; privateScalar: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const pub = publicKey.export({ format: 'jwk' });
  const priv = privateKey.export({ format: 'jwk' });
  if (!pub.x || !pub.y || !priv.d) throw new Error('could not export the VAPID key');
  const point = Buffer.concat([Buffer.from([0x04]), Buffer.from(pub.x, 'base64url'), Buffer.from(pub.y, 'base64url')]);
  return { publicKey: b64url(point), privateScalar: priv.d };
}

/** The saved key pair, made and saved the first time it is needed. */
export function ensureVapidKeys(rt: Runtime): VapidKeys {
  const publicKey = settingValue(rt, 'VAPID_PUBLIC_KEY');
  const scalar = settingValue(rt, 'VAPID_PRIVATE_KEY');
  if (publicKey && scalar) return { publicKey, privateKey: keyFromParts(publicKey, scalar) };
  const made = generateVapidKeys();
  writeSettings(rt.store, rt.cfg.tokenSecret, { VAPID_PUBLIC_KEY: made.publicKey, VAPID_PRIVATE_KEY: made.privateScalar }, 'system');
  return { publicKey: made.publicKey, privateKey: keyFromParts(made.publicKey, made.privateScalar) };
}

/** Browsers only allow push on https pages (and on this computer, for trying it out). */
export function pushPossible(publicBaseUrl: string): boolean {
  try {
    const url = new URL(publicBaseUrl);
    return url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  } catch {
    return false;
  }
}

/**
 * The signed token a push service checks: ES256 over header.payload, signature as raw r||s
 * (ieee-p1363, as JWS wants), audience = the push service's origin, valid for 12 hours.
 */
export function vapidJwt(privateKey: KeyObject, audience: string, subject: string, now: Date): string {
  const header = b64url(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const payload = b64url(JSON.stringify({ aud: audience, exp: Math.floor(now.getTime() / 1000) + 12 * 3600, sub: subject }));
  const input = `${header}.${payload}`;
  const signature = sign('sha256', Buffer.from(input), { key: privateKey, dsaEncoding: 'ieee-p1363' });
  return `${input}.${b64url(signature)}`;
}

/** The Authorization header value for one push service. */
export function vapidAuthorization(keys: VapidKeys, endpoint: string, subject: string, now: Date): string {
  const audience = new URL(endpoint).origin;
  return `vapid t=${vapidJwt(keys.privateKey, audience, subject, now)}, k=${keys.publicKey}`;
}
