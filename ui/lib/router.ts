/**
 * A small router on the browser's history API. Pages are plain components; `navigate` changes the
 * address without reloading, and `Link` renders a real <a> so opening in a new tab still works.
 */
import { h, type ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';

export { fillPattern, matchPattern, matchRoute, safeNextPath } from './route-match.js';

export interface AppLocation {
  path: string;
  search: string;
}

const listeners = new Set<() => void>();

function readLocation(): AppLocation {
  return { path: window.location.pathname, search: window.location.search };
}

function notify(): void {
  for (const listener of listeners) listener();
}

window.addEventListener('popstate', notify);

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  const here = window.location.pathname + window.location.search;
  if (to === here) return;
  if (opts.replace) window.history.replaceState(null, '', to);
  else {
    window.history.pushState(null, '', to);
    window.scrollTo({ top: 0 });
  }
  notify();
}

export function useLocation(): AppLocation {
  const [location, setLocation] = useState<AppLocation>(readLocation);
  useEffect(() => {
    const listener = () => setLocation(readLocation());
    listeners.add(listener);
    listener();
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return location;
}

export function useQueryParam(name: string): string | null {
  const { search } = useLocation();
  return new URLSearchParams(search).get(name);
}

export interface LinkProps {
  href: string;
  class?: string;
  replace?: boolean;
  children?: ComponentChildren;
  title?: string;
  'aria-label'?: string;
  'aria-current'?: 'page' | undefined;
  onClick?: () => void;
}

/** An in-app link: plain clicks stay in the app; Ctrl/Cmd/middle clicks open a new tab as usual. */
export function Link(props: LinkProps) {
  const { href, replace, onClick, children, ...rest } = props;
  return h(
    'a',
    {
      ...rest,
      href,
      onClick: (event: MouseEvent) => {
        onClick?.();
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        if (!href.startsWith('/')) return;
        event.preventDefault();
        navigate(href, { replace });
      },
    },
    children,
  );
}
