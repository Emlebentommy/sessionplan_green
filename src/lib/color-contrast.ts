/**
 * color-contrast — colour conversions and WCAG 2.x contrast math.
 *
 * Used for readable text on saved category/person colours
 * ({@link getContrastingTextColor}) and by the design system, which derives
 * the accent tokens from one colour (`src/lib/theme/deriveAccent.ts`).
 * HSL values follow CSS: hue 0–360, saturation and lightness 0–100.
 */

export type Rgb = readonly [r: number, g: number, b: number];
export type Hsl = readonly [h: number, s: number, l: number];

/** `#rgb` or `#rrggbb` (with or without `#`) → RGB 0–255; null for anything else. */
export const parseHex = (color: string): Rgb | null => {
  const hex = color.trim().replace(/^#/, '');
  const expanded = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
  if (!/^[\da-f]{6}$/i.test(expanded)) return null;
  return [0, 2, 4].map((offset) => parseInt(expanded.slice(offset, offset + 2), 16)) as unknown as Rgb;
};

/** RGB 0–255 → `#rrggbb` (lower case). */
export const rgbToHex = ([r, g, b]: Rgb): string =>
  `#${[r, g, b].map((channel) => Math.round(Math.min(255, Math.max(0, channel))).toString(16).padStart(2, '0')).join('')}`;

/** WCAG relative luminance (0 = black, 1 = white). */
export const relativeLuminance = ([r, g, b]: Rgb): number => {
  const [lr, lg, lb] = [r, g, b].map((value) => {
    const channel = value / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return lr * 0.2126 + lg * 0.7152 + lb * 0.0722;
};

/** WCAG contrast ratio of two colours, 1–21. */
export const contrastRatio = (a: Rgb, b: Rgb): number => {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

/** RGB 0–255 → HSL (h 0–360, s/l 0–100). */
export const rgbToHsl = ([r, g, b]: Rgb): Hsl => {
  const [nr, ng, nb] = [r / 255, g / 255, b / 255];
  const max = Math.max(nr, ng, nb);
  const min = Math.min(nr, ng, nb);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l * 100];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h: number;
  if (max === nr) h = (ng - nb) / d + (ng < nb ? 6 : 0);
  else if (max === ng) h = (nb - nr) / d + 2;
  else h = (nr - ng) / d + 4;
  return [h * 60, s * 100, l * 100];
};

/** HSL (h 0–360, s/l 0–100) → RGB 0–255 (not rounded). */
export const hslToRgb = ([h, s, l]: Hsl): Rgb => {
  const sat = Math.min(100, Math.max(0, s)) / 100;
  const light = Math.min(100, Math.max(0, l)) / 100;
  const k = (n: number) => (n + (((h % 360) + 360) % 360) / 30) % 12;
  const a = sat * Math.min(light, 1 - light);
  const f = (n: number) => light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0) * 255, f(8) * 255, f(4) * 255];
};

/** `#rrggbb` → HSL; null for an invalid colour. */
export const hexToHsl = (color: string): Hsl | null => {
  const rgb = parseHex(color);
  return rgb ? rgbToHsl(rgb) : null;
};

const round = (value: number, digits: number) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

/** The CSS variable format of the theme: `"H S% L%"` (used as `hsl(var(--x))`). */
export const toTriplet = ([h, s, l]: Hsl): string => `${round(h, 1)} ${round(s, 1)}% ${round(l, 1)}%`;

/** Parses `"H S% L%"` back into HSL; null if it is not a triplet. */
export const parseTriplet = (triplet: string): Hsl | null => {
  const match = /^\s*(-?[\d.]+)\s+([\d.]+)%\s+([\d.]+)%\s*$/.exec(triplet);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};

const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];

/** Choose a readable foreground without changing a saved category/person color. */
export const getContrastingTextColor = (color: string): '#000000' | '#ffffff' => {
  const rgb = parseHex(color);
  if (!rgb) return '#000000';
  return contrastRatio(rgb, BLACK) >= contrastRatio(rgb, WHITE) ? '#000000' : '#ffffff';
};
