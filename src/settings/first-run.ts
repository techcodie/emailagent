/**
 * What a fresh install needs so `npm start` works with no file editing: a data folder, a token
 * secret kept in it, sensible defaults, and a one-time setup code for the first account.
 */
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import type { Store } from '../db/store.js';

/** Used only when neither the database nor the environment sets them. */
export const FIRST_RUN_DEFAULTS: Readonly<Record<string, string>> = {
  PLATFORM_NAME: 'Your company',
  PLATFORM_DESCRIPTION: 'a company in India',
  COMPANY_LEGAL_NAME: 'Your company',
  POSTAL_ADDRESS: 'Address not set yet',
  PRIVACY_EMAIL: 'privacy@example.com',
  SITE_URL: 'https://www.example.com',
  MAIL_FROM: 'Your company <hello@example.com>',
  MAIL_TRANSPORT: 'file',
  SEGMENTS: 'fashion=Fashion designers and labels;film_ott=Costume teams in film and OTT',
  BRAND_COLOUR: '#5B4CDB',
};

/** A version 1 install sets all of these in its environment (.env) and needs no wizard. */
export const V1_REQUIRED = [
  'PLATFORM_NAME',
  'PLATFORM_DESCRIPTION',
  'COMPANY_LEGAL_NAME',
  'POSTAL_ADDRESS',
  'PRIVACY_EMAIL',
  'SITE_URL',
  'MAIL_FROM',
  'APPROVER_EMAILS',
  'TOKEN_SECRET',
] as const;

export function databasePathOf(env: NodeJS.ProcessEnv): string {
  const raw = (env.DATABASE_PATH ?? '').trim();
  if (raw === ':memory:') return ':memory:';
  return resolve(raw || 'data/outreach.db');
}

/** DATA_DIR, else the database's folder, else ./data. */
export function dataDirOf(env: NodeJS.ProcessEnv): string {
  const explicit = (env.DATA_DIR ?? '').trim();
  if (explicit) return resolve(explicit);
  const db = databasePathOf(env);
  return db === ':memory:' ? resolve('data') : dirname(db);
}

/** Creates the data folder readable by its owner only. An existing folder is left as it is. */
export function ensureDataDir(dir: string): void {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
}

let processSecret: string | null = null;

/**
 * TOKEN_SECRET signs links and derives the key that encrypts saved secrets. The environment wins;
 * otherwise it is made once and kept in `<dataDir>/token-secret` (0600). In-memory databases (tests)
 * get one secret per process. It is never printed.
 */
export function loadTokenSecret(env: NodeJS.ProcessEnv, dataDir: string, inMemory: boolean): string {
  const fromEnv = (env.TOKEN_SECRET ?? '').trim();
  if (fromEnv) return fromEnv;
  if (inMemory) return (processSecret ??= randomBytes(48).toString('base64url'));
  ensureDataDir(dataDir);
  const file = join(dataDir, 'token-secret');
  if (existsSync(file)) {
    const saved = readFileSync(file, 'utf8').trim();
    if (saved.length >= 32) return saved;
  }
  const secret = randomBytes(48).toString('base64url');
  writeFileSync(file, `${secret}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return secret;
}

// ---------------------------------------------------------------------------
// Setup code
// ---------------------------------------------------------------------------

/** Crockford base32: no I, L, O or U, so a code read aloud or copied by hand is hard to get wrong. */
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const memoryCodes = new WeakMap<Store, string>();

export function hasOwner(store: Store): boolean {
  return store.db.prepare("SELECT 1 FROM users WHERE role = 'owner' AND active = 1 LIMIT 1").get() !== undefined;
}

function newSetupCode(): string {
  let code = '';
  for (let i = 0; i < 8; i += 1) code += CROCKFORD[randomInt(CROCKFORD.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** "abcd efgh", "ABCD-EFGH" and "ABCDEFGH" are the same code; O→0 and I/L→1 as Crockford reads them. */
export function normaliseSetupCode(value: string): string {
  return value.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
}

/**
 * While no owner exists, the setup code is kept in `<dataDir>/setup-code.txt` (0600) and the same
 * code is reused across restarts. Returns the code, or null (and deletes the file) once an owner exists.
 */
export function ensureSetupCode(store: Store, dataDir: string, inMemory: boolean): string | null {
  if (hasOwner(store)) {
    deleteSetupCode(store, dataDir, inMemory);
    return null;
  }
  if (inMemory) {
    const known = memoryCodes.get(store);
    if (known) return known;
    const code = newSetupCode();
    memoryCodes.set(store, code);
    return code;
  }
  const file = join(dataDir, 'setup-code.txt');
  if (existsSync(file)) {
    const saved = readFileSync(file, 'utf8').trim();
    if (/^[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(saved)) return saved;
  }
  ensureDataDir(dataDir);
  const code = newSetupCode();
  writeFileSync(file, `${code}\n`, { mode: 0o600 });
  chmodSync(file, 0o600);
  return code;
}

export function checkSetupCode(store: Store, dataDir: string, inMemory: boolean, given: string): boolean {
  const expected = ensureSetupCode(store, dataDir, inMemory);
  if (!expected) return false;
  const a = Buffer.from(normaliseSetupCode(expected));
  const b = Buffer.from(normaliseSetupCode(given));
  return a.length === b.length && timingSafeEqual(a, b);
}

export function deleteSetupCode(store: Store, dataDir: string, inMemory: boolean): void {
  if (inMemory) {
    memoryCodes.delete(store);
    return;
  }
  rmSync(join(dataDir, 'setup-code.txt'), { force: true });
}

/** A request from this computer needs no setup code (the address is taken after trustProxy). */
export function isLoopbackAddress(ip: string): boolean {
  const bare = ip.replace(/^::ffff:/i, '');
  if (isIP(bare) === 4) return bare.startsWith('127.');
  return bare === '::1';
}

// ---------------------------------------------------------------------------
// Setup complete
// ---------------------------------------------------------------------------

/** The wizard is finished, demo data is loaded, or (a version 1 install) the environment sets it all. */
export function isSetupComplete(store: Store, env: NodeJS.ProcessEnv): boolean {
  if (store.getMeta('setup_completed_at')) return true;
  if (store.getMeta('demo_mode') === '1') return true;
  return V1_REQUIRED.every((name) => (env[name] ?? '').trim() !== '');
}
