import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { contrastRatio, hslToRgb, parseTriplet, type Rgb } from '@/lib/color-contrast';
import {
  ACCENT_TOKEN_NAMES,
  DEFAULT_ACCENT_TOKENS,
  deriveAccentTokens,
  isStronglyAdjusted,
  normalizeHexColor,
  SURFACES,
  TEXT_CONTRAST,
  UI_CONTRAST,
  type AccentTokens,
  type ThemeMode,
} from '@/lib/theme/deriveAccent';
import { ACCENT_PRESETS } from '@/lib/theme/design';

const rgb = (triplet: string): Rgb => {
  const hsl = parseTriplet(triplet);
  if (!hsl) throw new Error(`not a triplet: ${triplet}`);
  return hslToRgb(hsl);
};

const contrast = (a: string, b: string) => contrastRatio(rgb(a), rgb(b));

/** Every contrast promise of deriveAccent, for one mode. */
const expectAccessible = (tokens: AccentTokens, mode: ThemeMode, label: string) => {
  const surfaces = SURFACES[mode];
  const frame = [surfaces.background, surfaces.card];
  const textSurfaces = [surfaces.background, surfaces.card, surfaces.muted, surfaces.accent];
  const fg = tokens['primary-foreground'];
  const context = `${label} (${mode})`;

  for (const state of ['primary', 'primary-hover', 'primary-active'] as const) {
    expect(contrast(tokens[state], fg), `${context}: text on ${state}`).toBeGreaterThanOrEqual(TEXT_CONTRAST);
  }
  for (const surface of frame) {
    expect(contrast(tokens.primary, surface), `${context}: primary vs ${surface}`).toBeGreaterThanOrEqual(UI_CONTRAST);
    expect(contrast(tokens.ring, surface), `${context}: ring vs ${surface}`).toBeGreaterThanOrEqual(UI_CONTRAST);
  }
  for (const surface of textSurfaces) {
    expect(contrast(tokens['primary-text'], surface), `${context}: primary-text vs ${surface}`).toBeGreaterThanOrEqual(TEXT_CONTRAST);
  }
  expect(tokens['sidebar-primary']).toBe(tokens.primary);
  expect(tokens['sidebar-primary-foreground']).toBe(fg);
  expect(tokens['sidebar-ring']).toBe(tokens.ring);
};

/** A spread of hues and lightnesses, including the hard cases (yellow, white, black, greys). */
const SAMPLE_COLORS = [
  ...ACCENT_PRESETS.map((preset) => preset.value),
  '#000000', '#ffffff', '#808080', '#777777', '#f5f5f5', '#111111',
  '#ffff00', '#facc15', '#eab308', '#00ff00', '#22c55e', '#84cc16', '#00ffff', '#7cf4d9',
  '#ff0000', '#ff00ff', '#0000ff', '#1e3a8a', '#fb7185', '#a855f7', '#f97316', '#3b82f6',
];

describe('deriveAccentTokens', () => {
  it.each(SAMPLE_COLORS)('meets every contrast minimum for %s in light and dark mode', (color) => {
    const derived = deriveAccentTokens(color);
    expect(derived).not.toBeNull();
    expectAccessible(derived!.light, 'light', color);
    expectAccessible(derived!.dark, 'dark', color);
  });

  it('meets the minimums for a sweep over hue and lightness', () => {
    for (let hue = 0; hue < 360; hue += 30) {
      for (const lightness of [5, 25, 45, 60, 75, 95]) {
        const [r, g, b] = hslToRgb([hue, 85, lightness]);
        const hex = `#${[r, g, b].map((channel) => Math.round(channel).toString(16).padStart(2, '0')).join('')}`;
        const derived = deriveAccentTokens(hex)!;
        expectAccessible(derived.light, 'light', hex);
        expectAccessible(derived.dark, 'dark', hex);
      }
    }
  });

  it('keeps hue and saturation and only moves the lightness', () => {
    const derived = deriveAccentTokens('#16a34a')!;
    for (const mode of ['light', 'dark'] as const) {
      for (const name of ['primary', 'primary-text', 'primary-hover', 'primary-active'] as const) {
        const [h, s] = parseTriplet(derived[mode][name])!;
        expect(h).toBeCloseTo(142.1, 0);
        expect(s).toBeCloseTo(76.2, 0);
      }
    }
  });

  it('keeps a colour that already works as it is (the built-in blue)', () => {
    const derived = deriveAccentTokens('#2563eb')!;
    const [, , lightness] = parseTriplet(derived.light.primary)!;
    expect(lightness).toBeCloseTo(53.5, 0);
    expect(derived.light['primary-foreground']).toBe(SURFACES.light.lightForeground);
    expect(isStronglyAdjusted(derived)).toBe(false);
  });

  it('moves hover and active away from the text colour', () => {
    const lightText = deriveAccentTokens('#1e3a8a')!.light;
    expect(lightText['primary-foreground']).toBe(SURFACES.light.lightForeground);
    expect(parseTriplet(lightText['primary-hover'])![2]).toBeLessThan(parseTriplet(lightText.primary)![2]);

    const darkText = deriveAccentTokens('#ef4444')!.dark;
    expect(darkText['primary-foreground']).toBe(SURFACES.dark.darkForeground);
    expect(parseTriplet(darkText['primary-hover'])![2]).toBeGreaterThan(parseTriplet(darkText.primary)![2]);
    expect(parseTriplet(darkText['primary-active'])![2]).toBeGreaterThan(parseTriplet(darkText['primary-hover'])![2]);
  });

  it('reports colours that had to change a lot', () => {
    expect(isStronglyAdjusted(deriveAccentTokens('#ffffff')!)).toBe(true);
    expect(isStronglyAdjusted(deriveAccentTokens('#facc15')!)).toBe(true);
    expect(isStronglyAdjusted(deriveAccentTokens('#7c3aed')!)).toBe(false);
  });

  it('rejects invalid colours', () => {
    expect(deriveAccentTokens('blue')).toBeNull();
    expect(deriveAccentTokens('#12345')).toBeNull();
  });

  it('returns every token in both modes', () => {
    const derived = deriveAccentTokens('#0891b2')!;
    expect(Object.keys(derived.light).sort()).toEqual([...ACCENT_TOKEN_NAMES].sort());
    expect(Object.keys(derived.dark).sort()).toEqual([...ACCENT_TOKEN_NAMES].sort());
  });
});

describe('normalizeHexColor', () => {
  it.each([
    ['#ABCDEF', '#abcdef'],
    ['abcdef', '#abcdef'],
    [' #fff ', '#ffffff'],
    ['#ggg', null],
    ['', null],
    [null, null],
  ])('%s → %s', (input, expected) => {
    expect(normalizeHexColor(input)).toBe(expected);
  });
});

describe('theme stylesheet', () => {
  const css = readFileSync('public/assets/ui-theme.css', 'utf8');
  const block = (selector: string) => {
    const start = css.indexOf(`${selector} {`);
    return css.slice(start, css.indexOf('}', start));
  };
  const valueIn = (body: string, name: string) => {
    const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(body);
    if (!match) throw new Error(`--${name} missing`);
    // `var(--u-l-primary, 221 83% 53%)` → the fallback
    const fallback = /^var\(--u-[ld]-[a-z-]+,\s*(.+)\)$/.exec(match[1].trim());
    return (fallback ? fallback[1] : match[1]).trim();
  };
  const blocks: Record<ThemeMode, string> = { light: block(':root'), dark: block('.dark') };

  it.each(['light', 'dark'] as const)('mirrors the %s surfaces and default accent tokens', (mode) => {
    const surfaces = SURFACES[mode];
    expect(valueIn(blocks[mode], 'background')).toBe(surfaces.background);
    expect(valueIn(blocks[mode], 'card')).toBe(surfaces.card);
    expect(valueIn(blocks[mode], 'muted')).toBe(surfaces.muted);
    expect(valueIn(blocks[mode], 'accent')).toBe(surfaces.accent);
    for (const name of ACCENT_TOKEN_NAMES) {
      // The dark block only overrides what differs from light.
      const body = new RegExp(`--${name}:`).test(blocks[mode]) ? blocks[mode] : blocks.light;
      expect(valueIn(body, name), name).toBe(DEFAULT_ACCENT_TOKENS[mode][name]);
    }
  });

  it('lets every accent token be overridden per mode', () => {
    for (const name of ACCENT_TOKEN_NAMES) {
      expect(blocks.light).toContain(`var(--u-l-${name},`);
    }
    for (const name of ['primary', 'primary-text', 'primary-hover', 'primary-active', 'primary-foreground', 'ring', 'sidebar-primary', 'sidebar-primary-foreground', 'sidebar-ring']) {
      expect(blocks.dark).toContain(`var(--u-d-${name},`);
    }
  });
});
