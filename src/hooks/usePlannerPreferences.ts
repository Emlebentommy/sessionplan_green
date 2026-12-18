/**
 * usePlannerPreferences — the planner's UI preferences as React state.
 *
 * The switches (description preview, sounds, time strip) belong to the
 * person: they live in `prefs.planner` (userPrefsStore, saved to the server
 * when logged in). Which tool panel was open last and whether the tool bar is
 * collapsed depend on the screen, so they stay on the device (`plannerPanel`,
 * `plannerToolsCollapsed` in `workshopLocalStorage`, read and written by
 * src/modules/tools/useToolsState.ts). „Breite Ansicht“ is no
 * preference: it is a setting of the session for everyone who views it
 * (`layout.wide`, `src/lib/plan-layout.ts`).
 */
import { useCallback } from 'react';
import { setPrefs, useUserPrefs } from '@/lib/userPrefsStore';
import type { UserPrefs } from '@/lib/api/types';
import { setPlannerPanel, setPlannerToolsCollapsed } from '@/lib/workshopLocalStorage';

export type PlannerPrefs = Required<NonNullable<UserPrefs['planner']>>;

/** Values used while the person has not chosen otherwise. */
export const PLANNER_DEFAULTS: PlannerPrefs = {
  showFullPreviewText: true,
  playModeSounds: false,
  timeVisualizationStrip: false,
  keyboardShortcutsEnabled: true,
};

/** Stores one planner preference for the person. */
export const setPlannerPref = <K extends keyof PlannerPrefs>(key: K, value: PlannerPrefs[K]): void =>
  setPrefs({ planner: { [key]: value } });

/** Reactive read of one planner preference with its default applied. */
export const usePlannerPref = <K extends keyof PlannerPrefs>(key: K): PlannerPrefs[K] =>
  useUserPrefs((prefs) => prefs.planner?.[key] ?? PLANNER_DEFAULTS[key]);

/** Removes all stored planner preferences (back to {@link PLANNER_DEFAULTS}), also the tool panel and the collapsed tool bar remembered on this device. */
export const resetPlannerPrefs = (): void => {
  setPlannerPanel(null);
  setPlannerToolsCollapsed(false);
  setPrefs({
    planner: {
      showFullPreviewText: undefined,
      playModeSounds: undefined,
      timeVisualizationStrip: undefined,
      keyboardShortcutsEnabled: undefined,
    },
  });
};

interface PlannerPreferences {
  showFullPreviewText: boolean;
  playModeSounds: boolean;
  timeVisualizationStrip: boolean;
  setShowFullPreviewText: (value: boolean) => void;
  setPlayModeSounds: (value: boolean) => void;
  setTimeVisualizationStrip: (value: boolean) => void;
  /** Planner switches back to their defaults (and no tool panel remembered on this device). */
  resetToDefaults: () => void;
}

export const usePlannerPreferences = (): PlannerPreferences => {
  const showFullPreviewText = usePlannerPref('showFullPreviewText');
  const playModeSounds = usePlannerPref('playModeSounds');
  const timeVisualizationStrip = usePlannerPref('timeVisualizationStrip');

  const setShowFullPreviewText = useCallback((value: boolean) => setPlannerPref('showFullPreviewText', value), []);
  const setPlayModeSounds = useCallback((value: boolean) => setPlannerPref('playModeSounds', value), []);
  const setTimeVisualizationStrip = useCallback((value: boolean) => setPlannerPref('timeVisualizationStrip', value), []);

  return {
    showFullPreviewText,
    playModeSounds,
    timeVisualizationStrip,
    setShowFullPreviewText,
    setPlayModeSounds,
    setTimeVisualizationStrip,
    resetToDefaults: resetPlannerPrefs,
  };
};
