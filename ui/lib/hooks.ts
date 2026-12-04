/** Shared hooks: loading API data, polling while the page is visible, media queries, shortcuts. */
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { ApiEndpointKey, ApiEndpoints } from '../../src/api/contract.js';
import { api, ApiError, type ApiOptions } from './api.js';

export interface ApiState<T> {
  data: T | null;
  error: ApiError | null;
  loading: boolean;
  /** Loads again, keeping the current data on screen until the answer arrives. */
  reload: () => Promise<void>;
  /** Replaces the data with an answer from another call (for example after saving). */
  setData: (data: T) => void;
}

/**
 * Loads one endpoint and reloads when its params or query change. Pass `null` as the key to wait
 * (for example until another value is known).
 */
export function useApi<K extends ApiEndpointKey>(key: K | null, opts: ApiOptions<K> = {}): ApiState<ApiEndpoints[K]['response']> {
  type T = ApiEndpoints[K]['response'];
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState<boolean>(key !== null);
  const signature = JSON.stringify([key, opts.params ?? null, opts.query ?? null]);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const controller = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    if (key === null) return;
    controller.current?.abort();
    const abort = new AbortController();
    controller.current = abort;
    setLoading(true);
    try {
      const answer = await api(key, { ...optsRef.current, signal: abort.signal });
      if (abort.signal.aborted) return;
      setData(answer);
      setError(null);
    } catch (err) {
      if (abort.signal.aborted) return;
      setError(err instanceof ApiError ? err : new ApiError(0, 'server_error', 'Something went wrong. Please try again.'));
    } finally {
      if (!abort.signal.aborted) setLoading(false);
    }
  }, [signature]);

  useEffect(() => {
    void load();
    return () => controller.current?.abort();
  }, [load]);

  return { data, error, loading, reload: load, setData };
}

/** Runs `fn` every `ms` while the page is visible, and once more when it becomes visible again. */
export function usePoll(fn: () => void | Promise<void>, ms: number, enabled = true): void {
  const saved = useRef(fn);
  saved.current = fn;
  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    const tick = () => {
      if (document.visibilityState === 'visible') void saved.current();
    };
    const start = () => {
      window.clearInterval(timer);
      timer = window.setInterval(tick, ms);
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        tick();
        start();
      } else window.clearInterval(timer);
    };
    start();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ms, enabled]);
}

/** True while the media query matches, e.g. useMedia('(min-width: 900px)'). */
export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const onChange = () => setMatches(list.matches);
    onChange();
    list.addEventListener('change', onChange);
    return () => list.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** Desktop layout from 900 px wide, as in the design. */
export function useIsDesktop(): boolean {
  return useMedia('(min-width: 900px)');
}

export function useDocumentTitle(title: string, companyName?: string): void {
  useEffect(() => {
    document.title = companyName ? `${title} · ${companyName}` : title;
  }, [title, companyName]);
}

/** True when the key press happened while typing, so shortcuts stay out of the way. */
export function isTyping(event: KeyboardEvent): boolean {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
}

/**
 * Keyboard shortcuts for a page: single keys ("j", "?") and two-key sequences ("g i").
 * Ignored while typing or with Ctrl, Cmd or Alt held, so browser shortcuts keep working.
 */
export function useHotkeys(bindings: Record<string, (event: KeyboardEvent) => void>, enabled = true): void {
  const saved = useRef(bindings);
  saved.current = bindings;
  useEffect(() => {
    if (!enabled) return;
    let pending: string | null = null;
    let timer: number | undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTyping(event)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const key = event.key;
      const sequence = pending ? `${pending} ${key}` : null;
      const action = (sequence && saved.current[sequence]) || saved.current[key];
      window.clearTimeout(timer);
      if (action) {
        pending = null;
        event.preventDefault();
        action(event);
        return;
      }
      const starts = Object.keys(saved.current).some((k) => k.startsWith(`${key} `));
      pending = starts ? key : null;
      if (starts) timer = window.setTimeout(() => (pending = null), 1200);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.clearTimeout(timer);
    };
  }, [enabled]);
}

/**
 * The Inbox page tells the menu badge the new "needs a reply" count as soon as it has it (after a
 * Send or Mark done), so the badge never disagrees with the page until the next poll.
 */
const INBOX_COUNT_EVENT = 'outreach:inbox-count';

export function announceInboxCount(count: number): void {
  window.dispatchEvent(new CustomEvent<number>(INBOX_COUNT_EVENT, { detail: count }));
}

export function useInboxCountAnnouncements(onCount: (count: number) => void): void {
  useEffect(() => {
    const handler = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail === 'number') onCount(event.detail);
    };
    window.addEventListener(INBOX_COUNT_EVENT, handler);
    return () => window.removeEventListener(INBOX_COUNT_EVENT, handler);
  }, [onCount]);
}
