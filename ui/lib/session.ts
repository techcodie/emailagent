/**
 * Who is signed in, the setup state, brand and counts, from `GET /api/session`.
 * Every page reads it through `useSession()`; sign-in, sign-out and setup replace it.
 */
import { createContext, h, type ComponentChildren } from 'preact';
import { useCallback, useContext, useEffect, useMemo, useState } from 'preact/hooks';
import type { Role, SessionInfo } from '../../src/api/contract.js';
import { api, errorMessage, setCsrfToken, setNotSignedInHandler } from './api.js';
import { applyBrand } from './theme.js';

export interface SessionValue {
  info: SessionInfo | null;
  /** Set when the session could not be loaded (server down, no connection). */
  error: string | null;
  refresh: () => Promise<void>;
  /** Replaces the session with one an endpoint returned (sign-in, sign-out, setup). */
  setSession: (info: SessionInfo) => void;
  setUnread: (unread: number) => void;
}

const SessionContext = createContext<SessionValue | null>(null);

const RANK: Record<Role, number> = { viewer: 0, approver: 1, owner: 2 };

/** True when `role` is at least `needed` (viewer < approver < owner). */
export function roleAtLeast(role: Role | null | undefined, needed: Role): boolean {
  return role ? RANK[role] >= RANK[needed] : false;
}

export function SessionProvider(props: { children: ComponentChildren }) {
  const [info, setInfo] = useState<SessionInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  const setSession = useCallback((next: SessionInfo) => {
    setCsrfToken(next.csrfToken);
    applyBrand(next.brand.brandColour);
    setInfo(next);
    setError(null);
  }, []);

  const refresh = useCallback(async () => {
    try {
      setSession(await api('GET /api/session'));
    } catch (err) {
      setError(errorMessage(err) || 'Could not reach the app.');
    }
  }, [setSession]);

  const setUnread = useCallback((unread: number) => {
    setInfo((current) => (current && current.unreadUpdates !== unread ? { ...current, unreadUpdates: unread } : current));
  }, []);

  useEffect(() => {
    // A 401 anywhere means the session ended: reload it, and the router sends the person to sign in.
    setNotSignedInHandler(() => void refresh());
    void refresh();
  }, [refresh]);

  const value = useMemo<SessionValue>(() => ({ info, error, refresh, setSession, setUnread }), [info, error, refresh, setSession, setUnread]);
  return h(SessionContext.Provider, { value }, props.children);
}

export function useSession(): SessionValue {
  const value = useContext(SessionContext);
  if (!value) throw new Error('useSession() needs <SessionProvider> above it.');
  return value;
}

/** The signed-in person's role check, for showing or hiding actions. The server checks again. */
export function useCan(needed: Role): boolean {
  const { info } = useSession();
  return roleAtLeast(info?.user?.role, needed);
}
