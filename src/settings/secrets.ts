/**
 * Secrets saved in the database (the mail password, the Claude key) are encrypted with AES-256-GCM.
 * The key comes from TOKEN_SECRET through HKDF, so a copy of the database alone reveals nothing.
 * The setting's name is the additional data: a value cannot be moved to another key.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import type { SecretStatus } from '../api/contract.js';
import { log } from '../util/log.js';

const SALT = 'emailagent settings v1';
const INFO = 'settings-encryption';
const PREFIX = 'v1';

function keyFrom(tokenSecret: string): Buffer {
  return Buffer.from(hkdfSync('sha256', tokenSecret, SALT, INFO, 32));
}

export function encryptSecret(tokenSecret: string, name: string, plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyFrom(tokenSecret), iv);
  cipher.setAAD(Buffer.from(name, 'utf8'));
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [PREFIX, iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

/** The plain value, or null when it cannot be read (wrong key, another setting's value, damage). */
export function decryptSecret(tokenSecret: string, name: string, stored: string): string | null {
  const parts = stored.split('.');
  if (parts.length !== 4 || parts[0] !== PREFIX) return null;
  try {
    const [, iv, tag, body] = parts as [string, string, string, string];
    const decipher = createDecipheriv('aes-256-gcm', keyFrom(tokenSecret), Buffer.from(iv, 'base64url'));
    decipher.setAAD(Buffer.from(name, 'utf8'));
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
  } catch {
    // Only the key name is logged, never the value.
    log.warn('a saved secret could not be read; treating it as not saved', { key: name });
    return null;
  }
}

/** What the app may know about a secret: whether it is saved and its last 4 characters. */
/**
 * Whether a secret is saved. `showTail` gives its last 4 characters, for API keys only: the tail
 * of a mailbox password would help anyone guessing it.
 */
export function secretStatus(value: string | null | undefined, fromServer: boolean, showTail = true): SecretStatus {
  const saved = typeof value === 'string' && value.length > 0;
  return { saved, endsWith: showTail && saved && value.length >= 8 ? value.slice(-4) : null, fromServer };
}
