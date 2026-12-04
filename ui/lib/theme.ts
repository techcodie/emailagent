/**
 * Light, dark or system theme (stored on this device) and the brand colour from settings.
 * The stylesheet already follows the system before this runs, so there is no flash on load.
 */
import { brandPalette } from './colour.js';

export type ThemeChoice = 'system' | 'light' | 'dark';

const STORAGE_KEY = 'outreach.theme';
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');
let brandFill = '#5B4CDB';

export function getThemeChoice(): ThemeChoice {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

export function setThemeChoice(choice: ThemeChoice): void {
  try {
    if (choice === 'system') window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // Private browsing can refuse storage; the choice still applies until the page closes.
  }
  applyTheme(choice);
}

export function resolvedTheme(choice: ThemeChoice = getThemeChoice()): 'light' | 'dark' {
  return choice === 'system' ? (darkQuery.matches ? 'dark' : 'light') : choice;
}

export function applyTheme(choice: ThemeChoice = getThemeChoice()): void {
  const theme = resolvedTheme(choice);
  document.documentElement.dataset.theme = theme;
  setMetaThemeColour(theme === 'dark' ? '#111114' : brandFill);
}

/** Follows the system setting while the choice is "system". */
export function watchSystemTheme(): void {
  darkQuery.addEventListener('change', () => {
    if (getThemeChoice() === 'system') applyTheme('system');
  });
}

export function applyBrand(colour: string | null | undefined): void {
  const p = brandPalette(colour);
  const style = document.documentElement.style;
  style.setProperty('--brand', p.brand);
  style.setProperty('--brand-fill', p.fill);
  style.setProperty('--on-brand', p.onFill);
  style.setProperty('--brand-strong-light', p.strongLight);
  style.setProperty('--brand-strong-dark', p.strongDark);
  style.setProperty('--brand-soft-light', p.softLight);
  style.setProperty('--brand-soft-dark', p.softDark);
  brandFill = p.fill;
  if (resolvedTheme() === 'light') setMetaThemeColour(p.fill);
}

function setMetaThemeColour(colour: string): void {
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', colour);
}

/** Motion is skipped when the person asked their device for less of it. */
export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
