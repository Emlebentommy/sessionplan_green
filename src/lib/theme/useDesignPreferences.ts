/**
 * useDesignPreferences — the person's design settings for UI controls
 * (settings page, sidebar theme switch): the effective values plus setters
 * that write to the prefs store (saved to the server when logged in).
 * PreferencesSync (`src/components/settings/PreferencesSync.tsx`) applies
 * the result to the document.
 */
import { useCallback, useMemo } from 'react';
import { useTheme } from 'next-themes';
import { useBranding } from '@/contexts/AuthContext';
import { setPrefs, useUserPrefs, type PrefsPatch } from '@/lib/userPrefsStore';
import {
  DESIGN_DEFAULTS,
  isFontFamilyPreference,
  resolveDesign,
  type EffectiveDesign,
  type FontFamilyPreference,
  type ThemePreference,
} from './design';

const isThemePreference = (value: unknown): value is ThemePreference =>
  value === 'system' || value === 'light' || value === 'dark';

export interface DesignPreferences {
  /** Effective settings; `theme` is the active choice on this device when none is stored. */
  design: EffectiveDesign;
  /** The admin's default accent colour (null = built-in colour). */
  brandingAccent: string | null;
  /** The admin's default font (null = built-in Archivo). */
  brandingFont: FontFamilyPreference | null;
  /** Patch the stored design settings (`undefined` removes a field = default). */
  update(patch: NonNullable<PrefsPatch['design']>): void;
  /** Switches light/dark/system immediately and stores the choice. */
  setTheme(theme: ThemePreference): void;
  /** Back to the defaults (theme: system, accent: organisation colour). */
  reset(): void;
}

export function useDesignPreferences(): DesignPreferences {
  const stored = useUserPrefs((prefs) => prefs.design);
  const branding = useBranding();
  const { theme: activeTheme, setTheme: setNextTheme } = useTheme();

  const design = useMemo(() => {
    const resolved = resolveDesign(stored, branding);
    // No stored choice yet: show what this device currently uses.
    if (!stored?.theme && isThemePreference(activeTheme)) resolved.theme = activeTheme;
    return resolved;
  }, [stored, branding, activeTheme]);

  const update = useCallback((patch: NonNullable<PrefsPatch['design']>) => setPrefs({ design: patch }), []);

  const setTheme = useCallback((theme: ThemePreference) => {
    setPrefs({ design: { theme } });
    setNextTheme(theme);
  }, [setNextTheme]);

  const reset = useCallback(() => {
    setPrefs({
      design: {
        theme: DESIGN_DEFAULTS.theme,
        accentColor: undefined,
        fontScale: undefined,
        density: undefined,
        radius: undefined,
        fontFamily: undefined,
      },
    });
    setNextTheme(DESIGN_DEFAULTS.theme);
  }, [setNextTheme]);

  const brandingFont = isFontFamilyPreference(branding.fontFamily) ? branding.fontFamily : null;
  return { design, brandingAccent: branding.accentColor, brandingFont, update, setTheme, reset };
}
