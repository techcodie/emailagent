/**
 * The service worker: opens the installed app without a connection (the app shell is cached) and
 * shows push notifications. Pushes carry no payload, so nothing private passes through the push
 * service: on a push this fetches the newest unread updates from the app itself.
 *
 * The app's tsconfig uses the DOM library, so the few worker types needed are declared here.
 */

declare const __APP_SHELL__: string[];
declare const __BUILD_ID__: string;

interface ExtendableEventLike extends Event {
  waitUntil(promise: Promise<unknown>): void;
}
interface FetchEventLike extends ExtendableEventLike {
  request: Request;
  respondWith(response: Promise<Response> | Response): void;
}
interface NotificationEventLike extends ExtendableEventLike {
  notification: Notification & { data: unknown };
}
interface WindowClientLike {
  url: string;
  focus(): Promise<WindowClientLike>;
  navigate(url: string): Promise<WindowClientLike | null>;
}
interface WorkerScope {
  location: Location;
  registration: { showNotification(title: string, options?: NotificationOptions & { data?: unknown; renotify?: boolean }): Promise<void> };
  clients: {
    matchAll(options: { type: 'window'; includeUncontrolled: boolean }): Promise<WindowClientLike[]>;
    openWindow(url: string): Promise<WindowClientLike | null>;
    claim(): Promise<void>;
  };
  skipWaiting(): Promise<void>;
  addEventListener(type: 'install' | 'activate', listener: (event: ExtendableEventLike) => void): void;
  addEventListener(type: 'fetch', listener: (event: FetchEventLike) => void): void;
  addEventListener(type: 'push', listener: (event: ExtendableEventLike) => void): void;
  addEventListener(type: 'notificationclick', listener: (event: NotificationEventLike) => void): void;
}

interface PushedUpdate {
  id: number;
  title: string;
  body: string | null;
  href: string | null;
}

const sw = self as unknown as WorkerScope;
const CACHE = `outreach-shell-${__BUILD_ID__}`;

sw.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(__APP_SHELL__))
      .then(() => sw.skipWaiting()),
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('outreach-shell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => sw.clients.claim()),
  );
});

sw.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== sw.location.origin) return;
  // The API, sign-in pages, approval links and Claude's endpoints always go to the network:
  // nothing private is ever stored here.
  if (request.mode === 'navigate') {
    if (/^\/(api|approve|u|c|webhooks|admin|oauth|mcp|\.well-known)(\/|$)/.test(url.pathname)) return;
    event.respondWith(fetch(request).catch(() => caches.match('/').then((cached) => cached ?? Response.error())));
    return;
  }
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) {
    event.respondWith(caches.match(request).then((cached) => cached ?? fetch(request)));
  }
});

sw.addEventListener('push', (event) => {
  event.waitUntil(showNewestUpdates());
});

async function showNewestUpdates(): Promise<void> {
  try {
    const response = await fetch('/api/updates?unread=1&limit=3', { credentials: 'include', headers: { Accept: 'application/json' } });
    if (!response.ok) throw new Error(String(response.status));
    const page = (await response.json()) as { items?: PushedUpdate[] };
    const items = (page.items ?? []).slice(0, 3);
    if (items.length === 0) {
      await sw.registration.showNotification('Outreach', { body: 'There is something new in your outreach app.', tag: 'outreach', icon: '/icons/icon-192.png', data: { href: '/' } });
      return;
    }
    await Promise.all(
      items.map((u) =>
        sw.registration.showNotification(u.title, { body: u.body ?? undefined, tag: `update-${u.id}`, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png', data: { href: u.href ?? '/' } }),
      ),
    );
  } catch {
    // Signed out on this device, or offline: still say something happened, without details.
    await sw.registration.showNotification('Outreach', { body: 'Open the app to see what is new.', tag: 'outreach', icon: '/icons/icon-192.png', data: { href: '/' } });
  }
}

sw.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = event.notification.data as { href?: unknown } | null;
  const href = typeof data?.href === 'string' && data.href.startsWith('/') && !data.href.startsWith('//') ? data.href : '/';
  event.waitUntil(openOrFocus(new URL(href, sw.location.origin).href));
});

async function openOrFocus(target: string): Promise<void> {
  const windows = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const existing = windows.find((w) => new URL(w.url).origin === sw.location.origin);
  if (existing) {
    await existing.focus();
    await existing.navigate(target).catch(() => null);
    return;
  }
  await sw.clients.openWindow(target);
}

export {};
