/**
 * Web Push for the installed app. The server sends pushes without a payload; the service worker
 * then fetches the newest updates itself, so nothing private passes through the push service.
 */
import { api } from './api.js';

export function pushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** Registers the service worker (app shell for offline opening, push). Safe to call more than once. */
export async function registerServiceWorker(): Promise<ServiceWorkerRegistration | null> {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } catch {
    // Plain http on another computer cannot register one; the app works without it.
    return null;
  }
}

export async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (!pushSupported()) return null;
  const registration = await navigator.serviceWorker.getRegistration('/');
  return registration ? registration.pushManager.getSubscription() : null;
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
  const raw = atob(base64);
  const bytes = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export type PushOutcome = 'on' | 'blocked' | 'unsupported' | 'unavailable';

/**
 * Asks for permission and subscribes this device. "blocked": the person said no (they can change it
 * in the browser's site settings); "unavailable": the server cannot push here (no https).
 */
export async function subscribeToPush(): Promise<PushOutcome> {
  if (!pushSupported()) return 'unsupported';
  const key = await api('GET /api/push/key');
  if (!key.supported || !key.publicKey) return 'unavailable';
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return 'blocked';
  const registration = (await registerServiceWorker()) ?? (await navigator.serviceWorker.ready);
  const existing = await registration.pushManager.getSubscription();
  const subscription =
    existing ??
    (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToBytes(key.publicKey) }));
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!json.endpoint || !p256dh || !auth) return 'unavailable';
  await api('POST /api/push/subscribe', { body: { endpoint: json.endpoint, keys: { p256dh, auth } } });
  return 'on';
}

export async function unsubscribeFromPush(): Promise<void> {
  const subscription = await currentPushSubscription();
  if (!subscription) return;
  await api('POST /api/push/unsubscribe', { body: { endpoint: subscription.endpoint } });
  await subscription.unsubscribe();
}
