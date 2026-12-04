/**
 * Route matching without the browser, so it can be tested on its own.
 * Patterns are the contract's `UiRoute` strings: "/emails/:id", "/settings/:section".
 */

export interface RouteMatch<P extends string = string> {
  pattern: P;
  params: Record<string, string>;
}

/** Matches one pattern against a path. Trailing slashes are ignored; params are URL-decoded. */
export function matchPattern(pattern: string, path: string): Record<string, string> | null {
  const want = split(pattern);
  const got = split(path);
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const w = want[i] ?? '';
    const g = got[i] ?? '';
    if (w.startsWith(':')) {
      const value = safeDecode(g);
      if (value === null || value === '') return null;
      params[w.slice(1)] = value;
    } else if (w !== g) {
      return null;
    }
  }
  return params;
}

/**
 * The first matching pattern wins, so list fixed paths ("/contacts/import") before
 * patterns with parameters ("/contacts/:id").
 */
export function matchRoute<P extends string>(patterns: readonly P[], path: string): RouteMatch<P> | null {
  for (const pattern of patterns) {
    const params = matchPattern(pattern, path);
    if (params) return { pattern, params };
  }
  return null;
}

/** Fills a pattern's parameters: fillPattern("/emails/:id", { id: 12 }) → "/emails/12". */
export function fillPattern(pattern: string, params: Record<string, string | number>): string {
  return pattern.replace(/:([A-Za-z_]+)/g, (_, name: string) => {
    const value = params[name];
    if (value === undefined || value === '') throw new Error(`Missing path parameter "${name}" for ${pattern}`);
    return encodeURIComponent(String(value));
  });
}

/** Only same-site paths are allowed as a "next" address after sign-in, never another site. */
export function safeNextPath(next: string | null | undefined): string {
  if (!next || !next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\')) return '/';
  if (next.startsWith('/login')) return '/';
  return next;
}

function split(path: string): string[] {
  const clean = path.split('?')[0]?.split('#')[0] ?? '';
  return clean.split('/').filter((part) => part.length > 0);
}

function safeDecode(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}
