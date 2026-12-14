/**
 * usePlannerPreferences — the planner's UI preferences as React state.
 *
 * The switches (description preview, sounds, time strip) belong to the
 * person: they live in `prefs.planner` (userPrefsStore, saved to the server
 * when logged in). Whether the sidebar is collapsed depends on the screen,
 * so it stays on the device (`workshopLocalStorage`).
 */
import { useCallback, useState } from 'react';
import { getPrefs, setPrefs, useUserPrefs } from '@/lib/userPrefsStore';
import type { UserPrefs } from '@/lib/api/types';
import {
  getSidebarCollapsed,
  hasSidebarPreference,
  setSidebarCollapsed as persistSidebarCollapsed,
} from '@/lib/workshopLocalStorage';

export type PlannerPrefs = Required<NonNullable<UserPrefs['planner']>>;

/** Values used while the person has not chosen otherwise. */
export const PLANNER_DEFAULTS: PlannerPrefs = {
  showFullPreviewText: true,
  playModeSounds: false,
  timeVisualizationStrip: false,
  keyboardShortcutsEnabled: true,
};

/** One planner preference with its default applied (outside React). */
export const getPlannerPref = <K extends keyof PlannerPrefs>(key: K): PlannerPrefs[K] =>
  getPrefs().planner?.[key] ?? PLANNER_DEFAULTS[key];

/** Stores one planner preference for the person. */
export const setPlannerPref = <K extends keyof PlannerPrefs>(key: K, value: PlannerPrefs[K]): void =>
  setPrefs({ planner: { [key]: value } });

/** Reactive read of one planner preference with its default applied. */
export const usePlannerPref = <K extends keyof PlannerPrefs>(key: K): PlannerPrefs[K] =>
  useUserPrefs((prefs) => prefs.planner?.[key] ?? PLANNER_DEFAULTS[key]);

/** Removes all stored planner preferences (back to {@link PLANNER_DEFAULTS}). */
export const resetPlannerPrefs = (): void =>
  setPrefs({
    planner: {
      showFullPreviewText: undefined,
      playModeSounds: undefined,
      timeVisualizationStrip: undefined,
      keyboardShortcutsEnabled: undefined,
    },
  });

interface PlannerPreferences {
  sidebarCollapsed: boolean;
  showFullPreviewText: boolean;
  playModeSounds: boolean;
  timeVisualizationStrip: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  /** Expands the sidebar for a first block, unless the user chose a state. Not persisted. */
  expandSidebarByDefault: () => void;
  setShowFullPreviewText: (value: boolean) => void;
  setPlayModeSounds: (value: boolean) => void;
  setTimeVisualizationStrip: (value: boolean) => void;
  /** Planner switches back to their defaults (the sidebar state on this device stays). */
  resetToDefaults: () => void;
}

export const usePlannerPreferences = (): PlannerPreferences => {
  const [sidebarCollapsed, setSidebarCollapsedState] = useState(getSidebarCollapsed);
  const showFullPreviewText = usePlannerPref('showFullPreviewText');
  const playModeSounds = usePlannerPref('playModeSounds');
  const timeVisualizationStrip = usePlannerPref('timeVisualizationStrip');

  const setSidebarCollapsed = useCallback((collapsed: boolean) => {
    setSidebarCollapsedState(collapsed);
    persistSidebarCollapsed(collapsed);
  }, []);
  const expandSidebarByDefault = useCallback(() => {
    if (!hasSidebarPreference()) setSidebarCollapsedState(false);
  }, []);
  const setShowFullPreviewText = useCallback((value: boolean) => setPlannerPref('showFullPreviewText', value), []);
  const setPlayModeSounds = useCallback((value: boolean) => setPlannerPref('playModeSounds', value), []);
  const setTimeVisualizationStrip = useCallback((value: boolean) => setPlannerPref('timeVisualizationStrip', value), []);

  return {
    sidebarCollapsed,
    showFullPreviewText,
    playModeSounds,
    timeVisualizationStrip,
    setSidebarCollapsed,
    expandSidebarByDefault,
    setShowFullPreviewText,
    setPlayModeSounds,
    setTimeVisualizationStrip,
    resetToDefaults: resetPlannerPrefs,
  };
};
