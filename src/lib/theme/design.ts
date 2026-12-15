/**
 * design — applies the personal design settings to the document.
 *
 * Precedence for the accent colour: person (`prefs.design.accentColor`) →
 * admin branding (`branding.accentColor`) → built-in default (the values in
 * `public/assets/ui-theme.css`). The font follows the same order (person →
 * `branding.fontFamily` → Archivo). All other settings: person → default.
 *
 * How it reaches the CSS:
 * - accent: `--u-l-<token>` / `--u-d-<token>` on `<html>`; `ui-theme.css`
 *   reads them with the default as fallback (`--primary: var(--u-l-primary, …)`),
 *   so light and dark values can be set at the same time;
 * - font size: `font-size` on `<html>` (all sizes and spacing are in rem);
 * - density: `data-density="compact"` on `<html>` (rules in `src/index.css`);
 * - corner radius: `--radius`; font: `--font-sans`.
 *
 * The result is cached in `localStorage['sp:design']`; the pre-paint script
 * (`public/assets/pre-paint.js`) applies that cache before the first paint
 * and preloads only the files of the active font (`DesignSnapshot.font`;
 * keep both in sync).
 */
import type { Branding, FontFamilyName, UserPrefs } from '@/lib/api/types';
import { ACCENT_TOKEN_NAMES, DEFAULT_ACCENT_TOKENS, deriveAccentTokens, normalizeHexColor, type ThemeMode } from './deriveAccent';

export type ThemePreference = 'system' | 'light' | 'dark';
export type FontScale = 'sm' | 'md' | 'lg' | 'xl';
export type Density = 'comfortable' | 'compact';
export type RadiusPreference = 'none' | 'sm' | 'md' | 'lg';
export type FontFamilyPreference = FontFamilyName;

/** The design settings with every default filled in. */
export interface EffectiveDesign {
  theme: ThemePreference;
  /** `#rrggbb`, or null for the built-in colour. */
  accentColor: string | null;
  /** Where {@link accentColor} comes from. */
  accentSource: 'person' | 'branding' | 'default';
  fontScale: FontScale;
  density: Density;
  radius: RadiusPreference;
  fontFamily: FontFamilyPreference;
  /** Where {@link fontFamily} comes from. */
  fontSource: 'person' | 'branding' | 'default';
}

export const DESIGN_DEFAULTS = {
  theme: 'system',
  fontScale: 'md',
  density: 'comfortable',
  radius: 'md',
  fontFamily: 'archivo',
} as const satisfies Omit<EffectiveDesign, 'accentColor' | 'accentSource' | 'fontSource'>;

export const THEME_OPTIONS: readonly ThemePreference[] = ['light', 'dark', 'system'];
export const FONT_SCALE_OPTIONS: readonly FontScale[] = ['sm', 'md', 'lg', 'xl'];
export const DENSITY_OPTIONS: readonly Density[] = ['comfortable', 'compact'];
export const RADIUS_OPTIONS: readonly RadiusPreference[] = ['none', 'sm', 'md', 'lg'];
export const FONT_FAMILY_OPTIONS: readonly FontFamilyPreference[] = ['archivo', 'ptsans', 'system'];

/** Narrows an unknown value (stored prefs, branding of an older/newer server) to a font option. */
export const isFontFamilyPreference = (value: unknown): value is FontFamilyPreference =>
  typeof value === 'string' && (FONT_FAMILY_OPTIONS as readonly string[]).includes(value);

/** Root font size per scale; `md` keeps the browser's size. */
export const FONT_SCALE_VALUES: Record<FontScale, string | null> = { sm: '87.5%', md: null, lg: '112.5%', xl: '125%' };
/** `--radius` per option; `md` keeps the stylesheet value (0.625rem). */
export const RADIUS_VALUES: Record<RadiusPreference, string | null> = { none: '0rem', sm: '0.375rem', md: null, lg: '1rem' };
/**
 * `--font-sans` per option; `archivo` keeps the stylesheet value (bundled
 * Archivo). PT Sans is bundled too (`@font-face` in `ui-theme.css`).
 */
export const FONT_FAMILY_VALUES: Record<FontFamilyPreference, string | null> = {
  archivo: null,
  ptsans: "'PT Sans', system-ui, sans-serif",
  system: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif",
};

/** Accent presets offered in the settings (Tailwind 600 shades); the first one is the built-in colour. */
export const ACCENT_PRESETS = [
  { value: '#2563eb', name: 'blue' },
  { value: '#4f46e5', name: 'indigo' },
  { value: '#7c3aed', name: 'violet' },
  { value: '#c026d3', name: 'fuchsia' },
  { value: '#db2777', name: 'pink' },
  { value: '#dc2626', name: 'red' },
  { value: '#ea580c', name: 'orange' },
  { value: '#ca8a04', name: 'gold' },
  { value: '#16a34a', name: 'green' },
  { value: '#0d9488', name: 'teal' },
  { value: '#0891b2', name: 'cyan' },
  { value: '#475569', name: 'slate' },
] as const;

/** The built-in accent (light `--primary` of `ui-theme.css`, 221 83% 53%). */
export const BUILT_IN_ACCENT = ACCENT_PRESETS[0].value;

export const DESIGN_CACHE_KEY = 'sp:design';

/** What {@link applyDesignSnapshot} writes to `<html>`; also the shape of the pre-paint cache. */
export interface DesignSnapshot {
  v: 1;
  /** CSS custom properties set on `<html>` (`--u-l-primary`, `--radius`, …). */
  vars: Record<string, string>;
  /** `font-size` of `<html>`, or null for the browser default. */
  fontSize: string | null;
  /** `data-density` of `<html>`, or null for the default (comfortable). */
  density: 'compact' | null;
  /**
   * Active font when it is not the built-in Archivo; the pre-paint script
   * preloads its files (absent = Archivo, so default snapshots stay empty).
   */
  font?: Exclude<FontFamilyPreference, 'archivo'>;
}

/** Every custom property this module may set (so a change can remove the ones no longer needed). */
export const MANAGED_PROPERTIES: readonly string[] = [
  ...ACCENT_TOKEN_NAMES.flatMap((name) => [`--u-l-${name}`, `--u-d-${name}`]),
  '--radius',
  '--font-sans',
];

/** Combines the person's settings with the branding (see precedence above). */
export const resolveDesign = (
  design: UserPrefs['design'] | undefined,
  branding: Pick<Branding, 'accentColor' | 'fontFamily'> | null | undefined,
): EffectiveDesign => {
  const personal = normalizeHexColor(design?.accentColor);
  const organisation = normalizeHexColor(branding?.accentColor);
  const personalFont = isFontFamilyPreference(design?.fontFamily) ? design.fontFamily : null;
  const organisationFont = isFontFamilyPreference(branding?.fontFamily) ? branding.fontFamily : null;
  return {
    theme: design?.theme ?? DESIGN_DEFAULTS.theme,
    accentColor: personal ?? organisation,
    accentSource: personal ? 'person' : organisation ? 'branding' : 'default',
    fontScale: design?.fontScale ?? DESIGN_DEFAULTS.fontScale,
    density: design?.density ?? DESIGN_DEFAULTS.density,
    radius: design?.radius ?? DESIGN_DEFAULTS.radius,
    fontFamily: personalFont ?? organisationFont ?? DESIGN_DEFAULTS.fontFamily,
    fontSource: personalFont ? 'person' : organisationFont ? 'branding' : 'default',
  };
};

/** CSS custom properties for an accent colour (light and dark), or none for the default. */
export const accentVariables = (accentColor: string | null): Record<string, string> => {
  const derived = accentColor ? deriveAccentTokens(accentColor) : null;
  if (!derived) return {};
  const vars: Record<string, string> = {};
  for (const name of ACCENT_TOKEN_NAMES) {
    vars[`--u-l-${name}`] = derived.light[name];
    vars[`--u-d-${name}`] = derived.dark[name];
  }
  return vars;
};

/**
 * The accent tokens of one mode as plain custom properties (`--primary`, …),
 * for previews that show a colour inside one element without changing the
 * page (set them as inline style on the preview container). Null (or an
 * invalid colour) gives the built-in tokens.
 */
export const scopedAccentVariables = (accentColor: string | null, mode: ThemeMode): Record<string, string> => {
  const tokens = (accentColor ? deriveAccentTokens(accentColor)?.[mode] : null) ?? DEFAULT_ACCENT_TOKENS[mode];
  return Object.fromEntries(ACCENT_TOKEN_NAMES.map((name) => [`--${name}`, tokens[name]]));
};

/** The document changes for a design (pure; see {@link applyDesignSnapshot}). */
export const buildDesignSnapshot = (design: EffectiveDesign): DesignSnapshot => {
  const vars = accentVariables(design.accentColor);
  const radius = RADIUS_VALUES[design.radius];
  if (radius) vars['--radius'] = radius;
  const font = FONT_FAMILY_VALUES[design.fontFamily];
  if (font) vars['--font-sans'] = font;
  const snapshot: DesignSnapshot = {
    v: 1,
    vars,
    fontSize: FONT_SCALE_VALUES[design.fontScale],
    density: design.density === 'compact' ? 'compact' : null,
  };
  if (design.fontFamily !== 'archivo') snapshot.font = design.fontFamily;
  return snapshot;
};

/** Writes a snapshot to `<html>` and removes what an earlier snapshot set but this one does not. */
export const applyDesignSnapshot = (snapshot: DesignSnapshot, root: HTMLElement = document.documentElement): void => {
  for (const property of MANAGED_PROPERTIES) {
    const value = snapshot.vars[property];
    if (value) root.style.setProperty(property, value);
    else root.style.removeProperty(property);
  }
  root.style.fontSize = snapshot.fontSize ?? '';
  if (snapshot.density) root.dataset.density = snapshot.density;
  else delete root.dataset.density;
};

/** Caches the snapshot for the pre-paint script (`public/assets/pre-paint.js`). */
export const writeDesignCache = (snapshot: DesignSnapshot): void => {
  try {
    const isDefault = Object.keys(snapshot.vars).length === 0 && !snapshot.fontSize && !snapshot.density;
    if (isDefault) localStorage.removeItem(DESIGN_CACHE_KEY);
    else localStorage.setItem(DESIGN_CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Storage unavailable: the design still applies, only the next start may flash.
  }
};

/** Applies a design to the document and caches it for the next start. */
export const applyDesign = (design: EffectiveDesign): DesignSnapshot => {
  const snapshot = buildDesignSnapshot(design);
  applyDesignSnapshot(snapshot);
  writeDesignCache(snapshot);
  return snapshot;
};
