/**
 * Colour maths for the brand colour from settings. Works without the browser so it can be tested.
 * Contrast follows WCAG 2.2: AA needs 4.5:1 for text and 3:1 for controls and focus rings.
 */

export interface Rgb {
  r: number;
  g: number;
  b: number;
}

export interface BrandPalette {
  /** The colour as chosen, for accents (dots, bars). */
  brand: string;
  /** Fill for primary buttons: the brand, darkened only when its label could not reach 4.5:1. */
  fill: string;
  /** Text on `fill`: white or near-black, whichever reads better. */
  onFill: string;
  /** Brand text and focus rings on light surfaces: at least 4.5:1 on the greyest of them. */
  strongLight: string;
  /** Brand text and focus rings on dark surfaces: at least 4.5:1 on the lightest of them. */
  strongDark: string;
  /** A faint wash of the brand for selected rows and soft chips, light and dark. */
  softLight: string;
  softDark: string;
}

export const DEFAULT_BRAND = '#5B4CDB';
const WHITE = '#FFFFFF';
const INK = '#111111';
/**
 * The surfaces brand text sits on that are hardest to read against: hover rows and soft chips in
 * the light theme, hover rows in the dark one (keep in step with tokens.css). Passing on these
 * means passing on every lighter (or darker) surface too.
 */
export const LIGHT_SURFACE = '#ECECF0';
export const DARK_SURFACE = '#232329';

export function parseHex(input: string): Rgb | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input.trim());
  if (!m || !m[1]) return null;
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return { r: parseInt(hex.slice(0, 2), 16), g: parseInt(hex.slice(2, 4), 16), b: parseInt(hex.slice(4, 6), 16) };
}

export function toHex({ r, g, b }: Rgb): string {
  const part = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0');
  return `#${part(r)}${part(g)}${part(b)}`.toUpperCase();
}

export function luminance(rgb: Rgb): number {
  const channel = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
}

export function contrast(a: string, b: string): number {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return 1;
  const [hi, lo] = [luminance(x), luminance(y)].sort((p, q) => q - p) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/** Mixes towards black (amount > 0) or white (amount < 0), 0..1. */
export function shade(hex: string, amount: number): string {
  const rgb = parseHex(hex) ?? (parseHex(DEFAULT_BRAND) as Rgb);
  const target = amount >= 0 ? 0 : 255;
  const t = Math.min(1, Math.abs(amount));
  return toHex({ r: rgb.r + (target - rgb.r) * t, g: rgb.g + (target - rgb.g) * t, b: rgb.b + (target - rgb.b) * t });
}

/** Steps the colour darker (or lighter) until it reaches `ratio` against `against`. */
export function adjustUntil(hex: string, against: string, ratio: number, direction: 'darker' | 'lighter'): string {
  let current = toHex(parseHex(hex) ?? (parseHex(DEFAULT_BRAND) as Rgb));
  for (let step = 1; step <= 40 && contrast(current, against) < ratio; step++) {
    current = shade(hex, direction === 'darker' ? step * 0.025 : -step * 0.025);
  }
  return current;
}

export function brandPalette(input: string | null | undefined): BrandPalette {
  const brand = toHex(parseHex(input ?? '') ?? (parseHex(DEFAULT_BRAND) as Rgb));
  const onWhite = contrast(brand, WHITE);
  const onInk = contrast(brand, INK);
  let fill = brand;
  let onFill = onWhite >= onInk ? WHITE : INK;
  if (Math.max(onWhite, onInk) < 4.5) {
    // A mid-tone where neither label colour reaches AA: darken the fill under a white label.
    fill = adjustUntil(brand, WHITE, 4.5, 'darker');
    onFill = WHITE;
  }
  const rgb = parseHex(brand) as Rgb;
  // Brand text also sits on the brand's own soft chips, which are lighter than the dark hover row
  // for a strong colour: it has to pass on whichever of the two is lighter.
  const chipDark = mixOver(rgb, DARK_SURFACE, 0.22);
  const darkHardest = contrast(chipDark, WHITE) < contrast(DARK_SURFACE, WHITE) ? chipDark : DARK_SURFACE;
  return {
    brand,
    fill,
    onFill,
    strongLight: adjustUntil(brand, LIGHT_SURFACE, 4.5, 'darker'),
    strongDark: adjustUntil(brand, darkHardest, 4.5, 'lighter'),
    softLight: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.10)`,
    softDark: `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.22)`,
  };
}

/** The solid colour `fg` at `alpha` gives over the surface `bg` (how a soft chip really looks). */
export function mixOver(fg: Rgb, bg: string, alpha: number): string {
  const under = parseHex(bg) as Rgb;
  return toHex({ r: fg.r * alpha + under.r * (1 - alpha), g: fg.g * alpha + under.g * (1 - alpha), b: fg.b * alpha + under.b * (1 - alpha) });
}
