/**
 * The Settings page loads `GET /api/settings` once and shares it with every section; a section
 * shown on its own loads it itself.
 */
import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { SettingsView } from '../../../src/api/contract.js';
import { useApi } from '../../lib/hooks.js';

export interface SettingsState {
  view: SettingsView | null;
  error: string | null;
  reload: () => Promise<void>;
  setView: (view: SettingsView) => void;
}

export const SettingsContext = createContext<SettingsState | null>(null);

export function useSettingsView(): SettingsState {
  const shared = useContext(SettingsContext);
  const own = useApi(shared ? null : 'GET /api/settings');
  if (shared) return shared;
  return { view: own.data, error: own.error?.message ?? null, reload: own.reload, setView: own.setData };
}
