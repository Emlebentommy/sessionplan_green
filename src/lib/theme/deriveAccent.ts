/**
 * deriveAccent — turns one accent colour (`#rrggbb`) into the primary tokens
 * of the light and the dark theme, with WCAG 2.x contrast guarantees:
 *
 * - `primary` (buttons, switches, focus ring in light mode) reaches 3:1
 *   against the page background and cards (1.4.11 non-text contrast), and
 *   `primary-foreground` (text on primary) reaches 4.5:1 on it (1.4.3).
 * - `primary-hover`/`primary-active` move away from the foreground colour,
 *   so button text keeps at least the contrast of the resting state.
 * - `primary-text` (links, accent text) reaches 4.5:1 on background, card,
 *   muted and the hover surface `accent`.
 * - `ring` reaches 3:1 against background and cards.
 *
 * Hue and saturation of the chosen colour stay; only the lightness moves, as
 * little as needed. The surface colours mirror `public/assets/ui-theme.css`.
 */
import { contrastRatio, hexToHsl, hslToRgb, parseTriplet, toTriplet, type Hsl, type Rgb } from '@/lib/color-contrast';

/** Token names that follow the accent (CSS variables without `--`). */
export const ACCENT_TOKEN_NAMES = [
  'primary',
  'primary-text',
  'primary-hover',
  'primary-active',
  'primary-foreground',
  'ring',
  'sidebar-primary',
  'sidebar-primary-foreground',
  'sidebar-ring',
] as const;

export type AccentTokenName = (typeof ACCENT_TOKEN_NAMES)[number];
/** Token → `"H S% L%"` triplet. */
export type AccentTokens = Record<AccentTokenName, string>;
export type ThemeMode = 'light' | 'dark';

export interface DerivedAccent {
  light: AccentTokens;
  dark: AccentTokens;
  /**
   * How many lightness points `primary` had to move away from the chosen
   * colour per mode (dark mode starts from a lighter variant anyway, see
   * {@link DARK_MIN_LIGHTNESS}). Large values mean the colour looks clearly
   * different from what was picked.
   */
  shift: Record<ThemeMode, number>;
}

/** WCAG AA for normal text. */
export const TEXT_CONTRAST = 4.5;
/** WCAG AA for user-interface components and focus indicators. */
export const UI_CONTRAST = 3;
/** Shift (lightness points) above which the settings warn that the colour was adapted. */
export const STRONG_SHIFT = 15;
/** Dark mode starts from at least this lightness so accents do not sink into the dark surfaces. */
export const DARK_MIN_LIGHTNESS = 55;

interface ModeSurfaces {
  background: string;
  card: string;
  muted: string;
  accent: string;
  /** Text on primary when white is better. */
  lightForeground: string;
  /** Text on primary when dark is better. */
  darkForeground: string;
}

/** Surfaces of `public/assets/ui-theme.css` (keep in sync). */
export const SURFACES: Record<ThemeMode, ModeSurfaces> = {
  light: {
    background: '0 0% 98%',
    card: '0 0% 100%',
    muted: '220 14% 96%',
    accent: '220 16% 90%',
    lightForeground: '0 0% 100%',
    darkForeground: '220 20% 10%',
  },
  dark: {
    background: '220 20% 10%',
    card: '220 18% 14%',
    muted: '220 14% 18%',
    accent: '220 14% 26%',
    lightForeground: '0 0% 98%',
    darkForeground: '220 20% 10%',
  },
};

/** The built-in accent tokens of `public/assets/ui-theme.css` (keep in sync). */
export const DEFAULT_ACCENT_TOKENS: Record<ThemeMode, AccentTokens> = {
  light: {
    primary: '221 83% 53%',
    'primary-text': '221 83% 43%',
    'primary-hover': '221 83% 47%',
    'primary-active': '221 83% 41%',
    'primary-foreground': '0 0% 100%',
    ring: '221 83% 53%',
    'sidebar-primary': '221 83% 53%',
    'sidebar-primary-foreground': '0 0% 100%',
    'sidebar-ring': '221 83% 53%',
  },
  dark: {
    primary: '217 91% 60%',
    'primary-text': '217 95% 78%',
    'primary-hover': '217 91% 66%',
    'primary-active': '217 91% 72%',
    'primary-foreground': '220 20% 10%',
    ring: '217 95% 78%',
    'sidebar-primary': '217 91% 60%',
    'sidebar-primary-foreground': '220 20% 10%',
    'sidebar-ring': '217 95% 78%',
  },
};

const HOVER_STEP = 6;
const ACTIVE_STEP = 12;
const L_STEP = 0.5;

const rgbOfTriplet = (triplet: string): Rgb => hslToRgb(parseTriplet(triplet)!);

const clampL = (l: number) => Math.min(100, Math.max(0, l));

/** Every lightness 0–100 (in {@link L_STEP} steps), nearest to `start` first. */
const lightnessesByDistance = (start: number): number[] => {
  const values: number[] = [];
  for (let l = 0; l <= 100; l += L_STEP) values.push(l);
  return values.sort((a, b) => Math.abs(a - start) - Math.abs(b - start) || a - b);
};

/** Nearest lightness to `start` for which `accept` holds (there always is one for the predicates used here). */
const nearestLightness = (start: number, accept: (l: number) => boolean): number | null =>
  lightnessesByDistance(start).find(accept) ?? null;

const minContrast = (color: Rgb, against: Rgb[]) => Math.min(...against.map((other) => contrastRatio(color, other)));

const deriveMode = (base: Hsl, mode: ThemeMode): { tokens: AccentTokens; shift: number } => {
  const [h, s, baseL] = base;
  const surfaces = SURFACES[mode];
  const rgbAt = (l: number) => hslToRgb([h, s, l]);
  const frame = [surfaces.background, surfaces.card].map(rgbOfTriplet);
  const textSurfaces = [surfaces.background, surfaces.card, surfaces.muted, surfaces.accent].map(rgbOfTriplet);
  const start = mode === 'dark' ? Math.max(baseL, DARK_MIN_LIGHTNESS) : baseL;

  // Primary: pick the text colour (light or dark) that needs the smaller
  // lightness change to satisfy both contrast rules.
  const options = [surfaces.lightForeground, surfaces.darkForeground].map((foreground) => {
    const fg = rgbOfTriplet(foreground);
    const l = nearestLightness(start, (candidate) => {
      const rgb = rgbAt(candidate);
      return contrastRatio(rgb, fg) >= TEXT_CONTRAST && minContrast(rgb, frame) >= UI_CONTRAST;
    });
    return { foreground, fg, l };
  });
  const viable = options.filter((option): option is typeof option & { l: number } => option.l !== null);
  viable.sort((a, b) =>
    Math.abs(a.l - start) - Math.abs(b.l - start) || contrastRatio(rgbAt(b.l), b.fg) - contrastRatio(rgbAt(a.l), a.fg));
  const chosen = viable[0];
  const primaryL = chosen.l;

  // Hover/active move away from the text colour: darker under white text, lighter under dark text.
  const towardContrast = chosen.foreground === surfaces.lightForeground ? -1 : 1;
  const hoverL = clampL(primaryL + towardContrast * HOVER_STEP);
  const activeL = clampL(primaryL + towardContrast * ACTIVE_STEP);

  // Accent text: darker than primary in light mode, lighter in dark mode.
  const textStart = mode === 'light' ? Math.min(primaryL, 45) : Math.max(primaryL, 65);
  const textL = nearestLightness(textStart, (candidate) => minContrast(rgbAt(candidate), textSurfaces) >= TEXT_CONTRAST)!;

  const triplet = (l: number) => toTriplet([h, s, l]);
  const primary = triplet(primaryL);
  const primaryText = triplet(textL);
  // Light mode: the ring is the primary colour (3:1 guaranteed above); dark
  // mode uses the brighter text colour, as the default theme does.
  const ring = mode === 'light' ? primary : primaryText;

  return {
    tokens: {
      primary,
      'primary-text': primaryText,
      'primary-hover': triplet(hoverL),
      'primary-active': triplet(activeL),
      'primary-foreground': chosen.foreground,
      ring,
      'sidebar-primary': primary,
      'sidebar-primary-foreground': chosen.foreground,
      'sidebar-ring': ring,
    },
    shift: Math.abs(primaryL - start),
  };
};

/** Normalises `#RRGGBB`/`#rgb` to lower-case `#rrggbb`; null for anything else. */
export const normalizeHexColor = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') return null;
  const hex = value.trim().replace(/^#/, '').toLowerCase();
  if (/^[\da-f]{6}$/.test(hex)) return `#${hex}`;
  if (/^[\da-f]{3}$/.test(hex)) return `#${[...hex].map((c) => c + c).join('')}`;
  return null;
};

/** Light and dark primary tokens for an accent colour; null for an invalid colour. */
export const deriveAccentTokens = (color: string): DerivedAccent | null => {
  const hsl = hexToHsl(color);
  if (!hsl) return null;
  const light = deriveMode(hsl, 'light');
  const dark = deriveMode(hsl, 'dark');
  return { light: light.tokens, dark: dark.tokens, shift: { light: light.shift, dark: dark.shift } };
};

/** True when the colour had to be changed noticeably for contrast in at least one mode. */
export const isStronglyAdjusted = (derived: DerivedAccent): boolean =>
  derived.shift.light > STRONG_SHIFT || derived.shift.dark > STRONG_SHIFT;
