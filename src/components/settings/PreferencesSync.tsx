/**
 * PreferencesSync — keeps the document in step with the personal settings
 * and the admin branding. Render it once, inside AuthProvider and the
 * next-themes ThemeProvider (see `src/App.tsx`); it renders nothing.
 *
 * - design (accent, font size, density, radius, font): `applyDesign`
 * - light/dark/system: next-themes follows `prefs.design.theme` when set
 * - favicon and app name meta tags from the branding: `applyBranding`
 * - after login: planner switches that earlier versions kept on this device
 *   are taken over into the account once (unless the account has its own)
 *
 * Nothing is applied while the auth state is loading or could not be
 * loaded, so the pre-paint state (`public/assets/pre-paint.js`) stays until real data is
 * known (no flash back to the defaults).
 */
import { useEffect } from 'react';
import { useTheme } from 'next-themes';
import { DEFAULT_BRANDING, useOptionalAuth } from '@/contexts/AuthContext';
import { setPrefs, useUserPrefs } from '@/lib/userPrefsStore';
import { applyDesign, resolveDesign } from '@/lib/theme/design';
import { applyBranding } from '@/lib/theme/branding';
import { takeLegacyPlannerPrefs } from '@/lib/workshopLocalStorage';

export function PreferencesSync() {
  const auth = useOptionalAuth();
  const ready = !auth || auth.status === 'ready';
  const branding = auth?.branding ?? DEFAULT_BRANDING;
  const userId = auth?.user?.id ?? null;
  const design = useUserPrefs((prefs) => prefs.design);
  const hasPlannerPrefs = useUserPrefs((prefs) => prefs.planner !== undefined);
  const { theme, setTheme } = useTheme();

  useEffect(() => {
    if (ready) applyDesign(resolveDesign(design, branding));
  }, [ready, design, branding]);

  useEffect(() => {
    if (ready) applyBranding(branding);
  }, [ready, branding]);

  const preferredTheme = design?.theme;
  useEffect(() => {
    if (preferredTheme && preferredTheme !== theme) setTheme(preferredTheme);
  }, [preferredTheme, theme, setTheme]);

  useEffect(() => {
    if (userId === null) return;
    const legacy = takeLegacyPlannerPrefs();
    if (legacy && !hasPlannerPrefs) setPrefs({ planner: legacy });
  }, [userId, hasPlannerPrefs]);

  return null;
}
