/**
 * useKeyboardShortcutsEnabled — Reactive read of the "keyboard shortcuts" setting.
 *
 * Role: Character-key shortcuts must be switchable off (WCAG 2.1.4). The value
 *       is a personal planner preference (`prefs.planner.keyboardShortcutsEnabled`,
 *       saved with the account) and is read by the planner and by every button
 *       that names its shortcut in a tooltip.
 * Used by: WorkshopPlanner, KeyboardShortcutsDialog, useShortcutLabels, settings page
 */
import { setPlannerPref, usePlannerPref } from './usePlannerPreferences';

export const updateKeyboardShortcutsEnabled = (value: boolean): void => {
  setPlannerPref('keyboardShortcutsEnabled', value);
};

export const useKeyboardShortcutsEnabled = (): boolean => usePlannerPref('keyboardShortcutsEnabled');
