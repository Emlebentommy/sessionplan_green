import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { contrastRatio, hslToRgb, parseTriplet, type Rgb } from '@/lib/color-contrast';
import { PRESET_COLORS } from '@/lib/colorPresets';
import { SURFACES } from '@/lib/theme/deriveAccent';
import {
  containerColorAttributes,
  containerColorOf,
  deriveContainerColors,
  DEFAULT_CONTAINER_COLORS,
  type ContainerKind,
} from '@/lib/theme/containerColor';

/** What the browser renders: HSL → 8-bit RGB. */
const rendered = (triplet: string): Rgb => hslToRgb(parseTriplet(triplet)!).map(Math.round) as unknown as Rgb;

const themeTokens = (mode: 'light' | 'dark') => {
  const css = readFileSync('public/assets/ui-theme.css', 'utf8');
  const block = mode === 'light' ? css.slice(css.indexOf(':root'), css.indexOf('.dark')) : css.slice(css.indexOf('.dark'));
  const token = (name: string) => new RegExp(`--${name}:\\s*([^;]+);`).exec(block)?.[1].trim();
  return token;
};

const expectClose = (actual: string, expected: string, tolerance: [number, number, number]) => {
  const a = parseTriplet(actual)!;
  const e = parseTriplet(expected)!;
  a.forEach((value, i) => expect(Math.abs(value - e[i]), `${actual} vs ${expected}`).toBeLessThanOrEqual(tolerance[i]));
};

const KINDS: ContainerKind[] = ['group', 'breakout'];
const COLORS = [...PRESET_COLORS.map((preset) => preset.value), '#000000', '#FFFFFF', '#FFFF00', '#EC4899', '#00FFFF'];

describe('deriveContainerColors', () => {
  it('reproduces the built-in violet group tokens from the default colour', () => {
    const colors = deriveContainerColors(DEFAULT_CONTAINER_COLORS.group, 'group')!;
    const light = themeTokens('light');
    const dark = themeTokens('dark');
    expectClose(colors.light.base, light('block-group')!, [1, 1, 1]);
    expectClose(colors.light.bg, light('block-group-bg')!, [1, 2, 0]);
    expectClose(colors.light.fg, light('block-group-foreground')!, [1, 1, 1]);
    expectClose(colors.dark.bg, dark('block-group-bg')!, [1, 1, 0]);
    expectClose(colors.dark.fg, dark('block-group-foreground')!, [1, 6, 1]);
  });

  it('reproduces the built-in pink breakout tokens from the default colour', () => {
    const colors = deriveContainerColors(DEFAULT_CONTAINER_COLORS.breakout, 'breakout')!;
    const light = themeTokens('light');
    const dark = themeTokens('dark');
    expectClose(colors.light.base, light('block-breakout')!, [1, 1, 1]);
    expectClose(colors.light.bg, light('block-breakout-bg')!, [1, 1, 0]);
    expectClose(colors.light.fg, light('block-breakout-foreground')!, [1, 7, 1]);
    expectClose(colors.dark.bg, dark('block-breakout-bg')!, [1, 1, 0]);
    expectClose(colors.dark.fg, dark('block-breakout-foreground')!, [1, 14, 1]);
  });

  it.each(KINDS.flatMap((kind) => COLORS.map((color) => [kind, color] as const)))(
    '%s %s: borders reach 3:1 and the pill text 4.5:1 in both themes',
    (kind, color) => {
      const colors = deriveContainerColors(color, kind)!;
      for (const mode of ['light', 'dark'] as const) {
        const { base, bg, fg } = colors[mode];
        const card = rendered(SURFACES[mode].card);
        expect(contrastRatio(rendered(base), rendered(bg)), `${mode} base/bg`).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(rendered(base), card), `${mode} base/card`).toBeGreaterThanOrEqual(3);
        expect(contrastRatio(rendered(fg), rendered(bg)), `${mode} fg/bg`).toBeGreaterThanOrEqual(4.5);
      }
    },
  );

  it('keeps hue and changes a colour that already contrasts well as little as possible', () => {
    const colors = deriveContainerColors('#3B82F6', 'group')!;
    const [h, , l] = parseTriplet(colors.light.base)!;
    // #3B82F6 is hsl(217.2 91.2% 59.8%): only rounded to the 0.5 lightness grid.
    expect(h).toBeCloseTo(217.2, 1);
    expect(Math.abs(l - 59.8)).toBeLessThanOrEqual(0.5);
    // Yellow is far too light on white: darkened in light mode, lifted to the dark-mode minimum (55) there.
    const yellow = deriveContainerColors('#FFFF00', 'group')!;
    expect(parseTriplet(yellow.light.base)![2]).toBeLessThan(40);
    expect(parseTriplet(yellow.dark.base)![2]).toBe(55);
  });

  it('returns null for anything but a hex colour', () => {
    expect(deriveContainerColors(undefined, 'group')).toBeNull();
    expect(deriveContainerColors('', 'group')).toBeNull();
    expect(deriveContainerColors('red', 'group')).toBeNull();
    expect(deriveContainerColors('#12345', 'breakout')).toBeNull();
    expect(deriveContainerColors('url(x); color: red', 'group')).toBeNull();
  });

  it('accepts upper- and lower-case and short hex colours alike', () => {
    expect(deriveContainerColors('#abc', 'group')).toEqual(deriveContainerColors('#AABBCC', 'group'));
    expect(containerColorOf('#AABBCC')).toBe('#aabbcc');
    expect(containerColorOf('nope')).toBeNull();
  });
});

describe('containerColorAttributes', () => {
  it('sets the data attribute and the light/dark variables for a valid colour', () => {
    const attributes = containerColorAttributes('#059669', 'breakout');
    expect(attributes['data-container-color']).toBe('breakout');
    expect(Object.keys(attributes.style!)).toEqual(['--cc-l', '--cc-l-bg', '--cc-l-fg', '--cc-d', '--cc-d-bg', '--cc-d-fg']);
    const style = attributes.style as Record<string, string>;
    expect(Object.values(style).every((value) => parseTriplet(value) !== null)).toBe(true);
  });

  it('is empty without an own colour, so the theme default applies', () => {
    expect(containerColorAttributes(undefined, 'group')).toEqual({});
    expect(containerColorAttributes('javascript:alert(1)', 'group')).toEqual({});
  });
});
