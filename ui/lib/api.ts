/**
 * The typed client for the JSON API. Every call is checked against `ApiEndpoints` in the contract,
 * so a page cannot send the wrong body or misread an answer.
 *
 * Kept free of browser-only names so tests can drive it with a fake `fetch`.
 */
import type { ApiEndpointKey, ApiEndpoints, ApiErrorBody, ApiErrorCode, PathOf, PathParams } from '../../src/api/contract.js';
import { fillPattern } from './route-match.js';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type QueryValue = string | number | boolean | null | undefined;

export interface ApiOptions<K extends ApiEndpointKey> {
  params?: PathParams<PathOf<K>>;
  query?: ApiEndpoints[K]['query'];
  body?: ApiEndpoints[K]['body'];
  signal?: AbortSignal;
}

export interface ApiClientConfig {
  fetch: typeof fetch;
  /** The CSRF token from the latest `SessionInfo`. */
  csrfToken: () => string;
  /** Called on `not_signed_in` so the app can send the person to the sign-in page. */
  onNotSignedIn?: () => void;
}

/** "GET /api/emails/:id" + { id: 3 } + { size: 'phone' } → ["GET", "/api/emails/3?size=phone"]. */
export function buildRequestPath<K extends ApiEndpointKey>(key: K, opts: Pick<ApiOptions<K>, 'params' | 'query'> = {}): [string, string] {
  const space = key.indexOf(' ');
  const method = key.slice(0, space);
  const pattern = key.slice(space + 1);
  const path = fillPattern(pattern, (opts.params ?? {}) as Record<string, string | number>);
  return [method, path + queryString(opts.query as Record<string, QueryValue> | undefined)];
}

export function queryString(query: Record<string, QueryValue> | undefined): string {
  if (!query) return '';
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    search.set(name, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

const FALLBACK_MESSAGES: Partial<Record<number, string>> = {
  403: 'You do not have permission to do that.',
  404: 'That could not be found. It may have been removed.',
  409: 'Something changed in the meantime. Please reload and try again.',
  413: 'That file is too large.',
  429: 'Too many tries. Please wait a little and try again.',
};

function codeForStatus(status: number): ApiErrorCode {
  if (status === 401) return 'not_signed_in';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 413) return 'too_large';
  if (status === 429) return 'rate_limited';
  return status >= 500 ? 'server_error' : 'bad_request';
}

function isErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null || !('error' in value)) return false;
  const error = (value as { error: unknown }).error;
  return typeof error === 'object' && error !== null && typeof (error as { message?: unknown }).message === 'string';
}

export function createApiClient(config: ApiClientConfig) {
  return async function call<K extends ApiEndpointKey>(key: K, opts: ApiOptions<K> = {}): Promise<ApiEndpoints[K]['response']> {
    const [method, path] = buildRequestPath(key, opts);
    const headers: Record<string, string> = { Accept: 'application/json' };
    const init: RequestInit = { method, headers, credentials: 'same-origin', signal: opts.signal };
    if (method !== 'GET') {
      headers['X-CSRF-Token'] = config.csrfToken();
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body ?? {});
    }
    let response: Response;
    try {
      response = await config.fetch(path, init);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') throw err;
      throw new ApiError(0, 'server_error', 'Could not reach the app. Check your internet connection and try again.');
    }
    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!response.ok) {
      const error = isErrorBody(data)
        ? new ApiError(response.status, data.error.code, data.error.message, data.error.fields ?? {})
        : new ApiError(response.status, codeForStatus(response.status), FALLBACK_MESSAGES[response.status] ?? 'Something went wrong on our side. Please try again in a minute.');
      if (error.code === 'not_signed_in') config.onNotSignedIn?.();
      throw error;
    }
    return data as ApiEndpoints[K]['response'];
  };
}

export type ApiCall = ReturnType<typeof createApiClient>;

// The app's single client. The session module keeps the token current and wires sign-in redirects.
let currentCsrf = '';
let notSignedInHandler: (() => void) | undefined;

export function setCsrfToken(token: string): void {
  currentCsrf = token;
}

export function setNotSignedInHandler(handler: () => void): void {
  notSignedInHandler = handler;
}

export const api: ApiCall = createApiClient({
  fetch: (input, init) => fetch(input, init),
  csrfToken: () => currentCsrf,
  onNotSignedIn: () => notSignedInHandler?.(),
});

/** A plain sentence for any thrown value, for toasts and inline errors. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error && err.name === 'AbortError') return '';
  return 'Something went wrong. Please try again.';
}
