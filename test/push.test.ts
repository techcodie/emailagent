/**
 * Web Push without a payload: the VAPID token verifies with the public key, updates map to push
 * kinds, only real push services are accepted, and a gone subscription (410) is removed.
 */
import { createPublicKey, verify } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PushKey } from '../src/api/contract.js';
import { loadConfig } from '../src/config.js';
import { dispatchPush, enabledPushKinds, pushKindOf, type PushFetch, type PushRequestInit } from '../src/push/dispatch.js';
import { allowedEndpoint, saveSubscription, subscriptionsFor } from '../src/push/repo.js';
import { ensureVapidKeys, generateVapidKeys, keyFromParts, pushPossible, vapidJwt } from '../src/push/vapid.js';
import { createRuntime, type Runtime } from '../src/runtime.js';
import { MemoryTransport } from '../src/send/transport.js';
import { writeSettings } from '../src/settings/store.js';
import { publishUpdate } from '../src/updates/publish.js';
import { buildServer, serverDepsFromRuntime } from '../src/web/server.js';
import { addUser, signedIn } from './helpers/app.js';
import { memoryStore, testEnv } from './helpers/config.js';

beforeAll(() => {
  process.env.OUTREACH_SILENT = '1';
});

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/device-one';

function runtime(overrides: Record<string, string> = {}): Runtime {
  return createRuntime({ cfg: loadConfig(testEnv(overrides)), store: memoryStore(), transport: new MemoryTransport(), llm: null, env: {} });
}

function fakeFetch(status: number): { fetch: PushFetch; calls: Array<{ url: string; init: PushRequestInit }> } {
  const calls: Array<{ url: string; init: PushRequestInit }> = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return { status };
    },
  };
}

describe('VAPID', () => {
  it('signs an ES256 token that verifies with the public key', () => {
    const made = generateVapidKeys();
    const key = keyFromParts(made.publicKey, made.privateScalar);
    const now = new Date('2026-12-07T04:30:00.000Z');
    const jwt = vapidJwt(key, 'https://fcm.googleapis.com', 'mailto:privacy@example.com', now);
    const [header, payload, signature] = jwt.split('.') as [string, string, string];
    expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ typ: 'JWT', alg: 'ES256' });
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { aud: string; exp: number; sub: string };
    expect(claims).toEqual({ aud: 'https://fcm.googleapis.com', exp: now.getTime() / 1000 + 12 * 3600, sub: 'mailto:privacy@example.com' });
    const point = Buffer.from(made.publicKey, 'base64url');
    expect(point).toHaveLength(65);
    const pub = createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') },
      format: 'jwk',
    });
    const sig = Buffer.from(signature, 'base64url');
    expect(sig).toHaveLength(64);
    expect(verify('sha256', Buffer.from(`${header}.${payload}`), { key: pub, dsaEncoding: 'ieee-p1363' }, sig)).toBe(true);
  });

  it('makes the key pair once and keeps the private part encrypted', () => {
    const rt = runtime();
    const first = ensureVapidKeys(rt);
    const second = ensureVapidKeys(rt);
    expect(second.publicKey).toBe(first.publicKey);
    const row = rt.store.db.prepare("SELECT value, secret FROM settings WHERE key = 'VAPID_PRIVATE_KEY'").get() as { value: string; secret: number };
    expect(row.secret).toBe(1);
    expect(row.value.startsWith('v1.')).toBe(true);
  });

  it('works only on https or this computer', () => {
    expect(pushPossible('https://outreach.example.com')).toBe(true);
    expect(pushPossible('http://localhost:8787')).toBe(true);
    expect(pushPossible('http://192.168.1.20:8787')).toBe(false);
  });
});

describe('push kinds and endpoints', () => {
  it('maps updates to the five push kinds', () => {
    expect(pushKindOf('email.approval_requested', null)).toBe('approval_needed');
    expect(pushKindOf('reply.received', 'interested')).toBe('interested_reply');
    expect(pushKindOf('reply.received', 'wants_call')).toBe('interested_reply');
    expect(pushKindOf('reply.received', 'question')).toBeNull();
    expect(pushKindOf('email.paused', null)).toBe('sending_paused');
    expect(pushKindOf('email.late_limit', null)).toBe('sending_paused');
    expect(pushKindOf('sending.stopped', null)).toBe('sending_paused');
    expect(pushKindOf('report.ready', null)).toBe('weekly_report');
    expect(pushKindOf('inbox.failing', null)).toBe('inbox_failing');
    expect(pushKindOf('email.drafted', null)).toBeNull();
  });

  it('accepts only browser push services over https', () => {
    expect(allowedEndpoint(ENDPOINT)).toBe(true);
    expect(allowedEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true);
    expect(allowedEndpoint('https://web.push.apple.com/abc')).toBe(true);
    expect(allowedEndpoint('http://fcm.googleapis.com/fcm/send/x')).toBe(false);
    expect(allowedEndpoint('https://169.254.169.254/latest')).toBe(false);
    expect(allowedEndpoint('https://evil.example.com/fcm.googleapis.com')).toBe(false);
    expect(allowedEndpoint('https://fcm.googleapis.com.evil.example.com/x')).toBe(false);
  });

  it('follows the saved choice of kinds', () => {
    const rt = runtime();
    expect(enabledPushKinds(rt).size).toBe(5);
    writeSettings(rt.store, rt.cfg.tokenSecret, { NOTIFY_PUSH_KINDS: 'approval_needed,weekly_report' }, 'test');
    expect([...enabledPushKinds(rt)].sort()).toEqual(['approval_needed', 'weekly_report']);
  });
});

describe('dispatch', () => {
  it('starts from the newest update, pushes once per device, and removes a gone subscription', async () => {
    const rt = runtime();
    const owner = await addUser(rt, 'owner@example.com', 'owner');
    const viewer = await addUser(rt, 'viewer@example.com', 'viewer', 'Vera');
    saveSubscription(rt.store, owner, { endpoint: ENDPOINT, p256dh: 'p256', auth: 'auth' });
    saveSubscription(rt.store, viewer, { endpoint: `${ENDPOINT}-viewer`, p256dh: 'p256', auth: 'auth' });
    publishUpdate(rt.store, { kind: 'email.approval_requested', tone: 'attention', title: 'Old news' });

    // The first run only remembers where it is: old history is never pushed.
    const first = fakeFetch(201);
    expect(await dispatchPush(rt, { fetch: first.fetch })).toEqual({ updates: 0, pushed: 0 });
    expect(first.calls).toHaveLength(0);

    publishUpdate(rt.store, { kind: 'email.approval_requested', tone: 'attention', title: 'Waiting for your OK' });
    publishUpdate(rt.store, { kind: 'email.drafted', tone: 'neutral', title: 'Draft written' });
    const second = fakeFetch(201);
    expect(await dispatchPush(rt, { fetch: second.fetch })).toEqual({ updates: 2, pushed: 1 });
    // Approvals go only to people who approve: the viewer's device stays quiet.
    expect(second.calls.map((c) => c.url)).toEqual([ENDPOINT]);
    const headers = second.calls[0]?.init.headers ?? {};
    expect(headers.Authorization).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]{87}$/);
    expect(headers.TTL).toBe('86400');
    expect(headers.Urgency).toBe('high');
    expect(headers['Content-Length']).toBe('0');

    publishUpdate(rt.store, { kind: 'report.ready', tone: 'neutral', title: 'Weekly report ready' });
    const gone = fakeFetch(410);
    await dispatchPush(rt, { fetch: gone.fetch });
    expect(gone.calls).toHaveLength(2);
    expect(gone.calls[0]?.init.headers.Urgency).toBe('normal');
    expect(subscriptionsFor(rt.store)).toHaveLength(0);
  });

  it('removes a subscription after five failures in a row', async () => {
    const rt = runtime();
    const owner = await addUser(rt, 'owner@example.com', 'owner');
    saveSubscription(rt.store, owner, { endpoint: ENDPOINT, p256dh: 'p', auth: 'a' });
    await dispatchPush(rt, { fetch: fakeFetch(201).fetch });
    for (let i = 0; i < 5; i++) {
      publishUpdate(rt.store, { kind: 'sending.stopped', tone: 'problem', title: `Stopped ${i}` });
      await dispatchPush(rt, { fetch: fakeFetch(500).fetch });
      expect(subscriptionsFor(rt.store)).toHaveLength(i < 4 ? 1 : 0);
    }
  });
});

describe('push API', () => {
  it('gives the key, saves this device for the person and refuses unknown push services', async () => {
    const rt = runtime();
    const app = buildServer(serverDepsFromRuntime(rt));
    await addUser(rt, 'viewer@example.com', 'viewer', 'Vera');
    const viewer = await signedIn(app, 'viewer@example.com');
    const key = (await viewer.get('/api/push/key')).json() as PushKey;
    expect(key.supported).toBe(true);
    expect(key.publicKey).toMatch(/^[\w-]{87}$/);
    const bad = await viewer.post('/api/push/subscribe', { endpoint: 'https://169.254.169.254/x', keys: { p256dh: 'abc', auth: 'def' } });
    expect(bad.statusCode).toBe(400);
    const ok = await viewer.post('/api/push/subscribe', { endpoint: ENDPOINT, keys: { p256dh: 'abc', auth: 'def' } });
    expect(ok.statusCode).toBe(200);
    expect(subscriptionsFor(rt.store)).toHaveLength(1);
    await viewer.post('/api/push/unsubscribe', { endpoint: ENDPOINT });
    expect(subscriptionsFor(rt.store)).toHaveLength(0);
    const test = await viewer.post('/api/push/test', {});
    expect(test.json()).toMatchObject({ ok: false });
  });

  it('says push is not possible on a plain http address', async () => {
    const rt = runtime({ PUBLIC_BASE_URL: 'http://192.168.1.20:8787' });
    const app = buildServer(serverDepsFromRuntime(rt));
    await addUser(rt, 'owner@example.com', 'owner');
    const owner = await signedIn(app, 'owner@example.com');
    expect((await owner.get('/api/push/key')).json()).toEqual({ publicKey: null, supported: false });
  });
});
