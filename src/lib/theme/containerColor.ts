/**
 * containerColor — the colour tokens of a group or breakout with its own
 * colour (`WorkshopItem.color`, `#rrggbb`).
 *
 * Groups and breakouts are drawn with the theme tokens `--block-group`,
 * `--block-group-bg`, `--block-group-foreground` (and the `--block-breakout*`
 * equivalents, see `public/assets/ui-theme.css`). An own colour replaces them
 * on the container's root: {@link containerColorAttributes} sets
 * `data-container-color` and the light/dark values as `--cc-*` variables, and
 * `src/index.css` maps those onto the tokens per theme. All Tailwind classes
 * (`border-block-group/60`, `bg-block-group-bg` …) then follow the colour.
 *
 * Contrast (WCAG 2.x), per theme:
 * - `base` (borders, tints) reaches 3:1 against the container background
 *   and the card surface (1.4.11 non-text contrast),
 * - `fg` (the "Gruppe • 3 Blöcke" pill) reaches 4.5:1 against the
 *   container background (1.4.3).
 * Hue and saturation stay; only the lightness moves, as little as needed. The
 * stored value is never put into styles unchecked: anything but a valid hex
 * colour counts as "no own colour".
 */
import type { CSSProperties } from 'react';
import { contrastRatio, hexToHsl, hslToRgb, parseTriplet, toTriplet, type Hsl, type Rgb } from '@/lib/color-contrast';
import { DARK_MIN_LIGHTNESS, normalizeHexColor, SURFACES, TEXT_CONTRAST, UI_CONTRAST, type ThemeMode } from './deriveAccent';
import { BREAKOUT_OVERLAY_COLOR, GROUP_OVERLAY_COLOR } from '@/lib/workshopDefaults';

export type ContainerKind = 'group' | 'breakout';

/** Tokens of one theme as `"H S% L%"` triplets. */
export interface ContainerTokens {
  /** Borders and tints (`--block-group` / `--block-breakout`). */
  base: string;
  /** Container background (`…-bg`). */
  bg: string;
  /** Text on the background (`…-foreground`). */
  fg: string;
}

export type ContainerColors = Record<ThemeMode, ContainerTokens>;

/** The colour a container shows without an own colour (also its "Standard" swatch). */
export const DEFAULT_CONTAINER_COLORS: Record<ContainerKind, string> = {
  group: GROUP_OVERLAY_COLOR,
  breakout: BREAKOUT_OVERLAY_COLOR,
};

interface ModeShape {
  /** Saturation cap and lightness of the background. */
  bgS: number;
  bgL: number;
  /** Saturation cap and start lightness of the foreground. */
  fgS: number;
  fgL: number;
}

/**
 * Shape of the built-in tokens in `ui-theme.css`, so that an own colour looks
 * like the default violet/pink in another hue (the default colours reproduce
 * the built-in tokens closely).
 */
const SHAPES: Record<ContainerKind, Record<ThemeMode, ModeShape>> = {
  group: {
    light: { bgS: 91, bgL: 98.5, fgS: 70, fgL: 43 },
    dark: { bgS: 30, bgL: 10, fgS: 95, fgL: 80 },
  },
  breakout: {
    light: { bgS: 41, bgL: 97, fgS: 75, fgL: 37 },
    dark: { bgS: 30, bgL: 8, fgS: 95, fgL: 80 },
  },
};

const L_STEP = 0.5;
/**
 * Extra contrast on top of the WCAG minimum: browsers round the colours to
 * 8-bit RGB, which can move a ratio by a few hundredths.
 */
const CONTRAST_MARGIN = 0.05;

/** Nearest lightness (in {@link L_STEP} steps) to `start` for which `accept` holds; ties go darker. */
const nearestLightness = (start: number, accept: (l: number) => boolean): number => {
  const from = Math.round(start / L_STEP) * L_STEP;
  for (let distance = 0; distance <= 100; distance += L_STEP) {
    for (const l of [from - distance, from + distance]) {
      if (l >= 0 && l <= 100 && accept(l)) return l;
    }
  }
  // Black or white always satisfy the contrast rules used here.
  return from < 50 ? 0 : 100;
};

const minContrast = (color: Rgb, against: Rgb[]) => Math.min(...against.map((other) => contrastRatio(color, other)));

/** Rounds like {@link toTriplet}, so that the contrast checked is the contrast rendered. */
const round1 = (value: number) => Math.round(value * 10) / 10;

const deriveMode = ([rawH, rawS, l]: Hsl, kind: ContainerKind, mode: ThemeMode): ContainerTokens => {
  const [h, s] = [round1(rawH), round1(rawS)];
  const shape = SHAPES[kind][mode];
  const bg: Hsl = [h, Math.min(s, shape.bgS), shape.bgL];
  const bgRgb = hslToRgb(bg);
  const card = hslToRgb(parseTriplet(SURFACES[mode].card)!);

  const baseStart = mode === 'dark' ? Math.max(l, DARK_MIN_LIGHTNESS) : l;
  const baseL = nearestLightness(baseStart, (candidate) =>
    minContrast(hslToRgb([h, s, candidate]), [bgRgb, card]) >= UI_CONTRAST + CONTRAST_MARGIN);

  const fgS = Math.min(s, shape.fgS);
  const fgL = nearestLightness(shape.fgL, (candidate) =>
    contrastRatio(hslToRgb([h, fgS, candidate]), bgRgb) >= TEXT_CONTRAST + CONTRAST_MARGIN);

  return { base: toTriplet([h, s, baseL]), bg: toTriplet(bg), fg: toTriplet([h, fgS, fgL]) };
};

const cache = new Map<string, ContainerColors | null>();

/** Light and dark tokens for a container colour; null when it is not a valid hex colour. */
export const deriveContainerColors = (color: string | null | undefined, kind: ContainerKind): ContainerColors | null => {
  const hex = normalizeHexColor(color);
  if (!hex) return null;
  const key = `${kind}:${hex}`;
  if (!cache.has(key)) {
    const hsl = hexToHsl(hex)!;
    cache.set(key, { light: deriveMode(hsl, kind, 'light'), dark: deriveMode(hsl, kind, 'dark') });
  }
  return cache.get(key)!;
};

/** The own colour of a container as `#rrggbb`, or null when it has none (or an invalid one). */
export const containerColorOf = (color: string | null | undefined): string | null => normalizeHexColor(color);

/** Props for a container's root element: `data-container-color` plus the `--cc-*` variables. */
export interface ContainerColorAttributes {
  'data-container-color'?: ContainerKind;
  style?: CSSProperties;
}

/**
 * Attributes that give a container's root its own colour (spread them on the
 * root and merge `style` with its own); empty without a valid colour, so the
 * theme's default tokens apply.
 */
export const containerColorAttributes = (
  color: string | null | undefined,
  kind: ContainerKind,
): ContainerColorAttributes => {
  const colors = deriveContainerColors(color, kind);
  if (!colors) return {};
  return {
    'data-container-color': kind,
    style: {
      '--cc-l': colors.light.base,
      '--cc-l-bg': colors.light.bg,
      '--cc-l-fg': colors.light.fg,
      '--cc-d': colors.dark.base,
      '--cc-d-bg': colors.dark.bg,
      '--cc-d-fg': colors.dark.fg,
    } as CSSProperties,
  };
};
