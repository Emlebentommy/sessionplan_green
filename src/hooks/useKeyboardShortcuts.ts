/**
 * useKeyboardShortcuts — Global keyboard shortcuts for the planner.
 *
 * Role: Binds window-level keydown handlers for major planner actions
 *       (add block / group / breakout, Enter appends a block and opens its
 *       title, block types 1-9, play mode, the tool panels H / M / S,
 *       focus session title/description, open date/start-time/
 *       share popovers, history and versions, switch to day 1-9, add a day). Skips when focus is inside an editable element
 *       (input, textarea, contenteditable) so text editing is never
 *       hijacked. Esc only blurs the current input (so the user can leave a
 *       field); it never closes the session (the ✕ in the header does) –
 *       menus, dialogs, panels and drags handle their own Escape. While Live Mode runs,
 *       → / PageDown and ← / PageUp (presenter clickers send these) move on and
 *       back, + / − change the current step by a minute, E adds five, P pauses,
 *       J opens the jump menu and F the presenter view; otherwise these keys
 *       keep their usual meaning. Shortcuts are described for people in
 *       lib/keyboard-shortcuts; a new one belongs in both places.
 * Used by: WorkshopPlanner
 */
import { useEffect } from 'react';
import type { BlockType } from '@/types/workshop';
import type { ToolId } from '@/modules/tools/toolsLayout';
import { isEditableTarget, isRadixOverlayOpen, isUntouchedTextField } from '@/lib/keyboard-shortcuts';

/** What the Live Mode keys do; pass it only while Live Mode runs. */
export interface LiveShortcutHandlers {
  onNext: () => void;
  onPrevious: () => void;
  onExtend1: () => void;
  onShorten1: () => void;
  onExtend5: () => void;
  onTogglePause: () => void;
  onOpenJump: () => void;
  onTogglePresenter: () => void;
}

export interface KeyboardShortcutsOptions {
  blockTypes: BlockType[];
  onAddBlock: () => void;
  /** Enter outside a field: a block at the end of the timeline, title focused. */
  onAppendBlock: () => void;
  onAddGroup: () => void;
  onAddBreakout: () => void;
  onAddBlockOfType: (blockTypeId: string) => void;
  /** Returns false when it did nothing (the key then keeps its default, e.g. scrolling). */
  onTogglePlayMode: () => boolean | void;
  /** H / M / S: the tool panels Hinzufügen, Mitwirkende, Session einrichten (absent: the keys do nothing). */
  onOpenTool?: (tool: ToolId) => void;
  onFocusSessionTitle: () => void;
  onFocusSessionDescription: () => void;
  onOpenStartTime: () => void;
  onOpenDate: () => void;
  onOpenShare: () => void;
  /** Shift+V: „Verlauf und Versionen“ (absent: the key does nothing). */
  onOpenHistory?: () => void;
  /** Day IDs of the plan in display order; Shift+1-9 selects by position. */
  dayIds: string[];
  onSelectDay: (dayId: string) => void;
  onAddDay: () => void;
  onUndo: () => void;
  onRedo: () => void;
  onShowHelp: () => void;
  /** True while the Alt overlay is up, which makes Alt+key act like the bare key. */
  isAltChordActive?: () => boolean;
  /** Live Mode keys; null/absent while Live Mode is off. */
  live?: LiveShortcutHandlers | null;
  /** The user's setting: false leaves only undo/redo and leaving a text field. */
  characterKeysEnabled?: boolean;
  enabled?: boolean;
}

/** Controls that Space and Enter activate themselves. */
const INTERACTIVE_SELECTOR =
  'button, a[href], [role="button"], [role="radio"], [role="checkbox"], [role="switch"], [role="tab"], [role="slider"]';

/** Controls that use the arrow keys themselves (menus, tabs, sliders, radio groups, lists). */
const ARROW_KEY_SELECTOR =
  '[role="slider"], [role="tab"], [role="tablist"], [role="radio"], [role="radiogroup"], [role="menu"], [role="menuitem"], [role="option"], [role="listbox"], [role="combobox"], [role="toolbar"], [data-roving-list]';

/** Bare keys of the tool panels. */
const TOOL_KEYS: Record<string, ToolId> = { h: 'add', m: 'people', s: 'setup' };

/** The letter of an Alt chord. Option on a Mac turns N into a dead key or a
 *  symbol, so that falls back to the physical key. */
const getAltChordKey = (event: KeyboardEvent, key: string): string =>
  /^[a-z]$/.test(key) ? key : event.code.replace(/^Key/, '').toLowerCase();

export const useKeyboardShortcuts = ({
  blockTypes,
  onAddBlock,
  onAppendBlock,
  onAddGroup,
  onAddBreakout,
  onAddBlockOfType,
  onTogglePlayMode,
  onOpenTool,
  onFocusSessionTitle,
  onFocusSessionDescription,
  onOpenStartTime,
  onOpenDate,
  onOpenShare,
  onOpenHistory,
  dayIds,
  onSelectDay,
  onAddDay,
  onUndo,
  onRedo,
  onShowHelp,
  isAltChordActive,
  live = null,
  characterKeysEnabled = true,
  enabled = true,
}: KeyboardShortcutsOptions): void => {
  useEffect(() => {
    if (!enabled) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      // A control or the drag sensor may already own this key.
      if (event.defaultPrevented) return;
      // Esc: leaves a text field (blur). Nothing else: it never closes the session.
      if (event.key === 'Escape' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
        if (event.isComposing) return;
        if (isEditableTarget(event.target)) {
          (event.target as HTMLElement).blur();
          event.preventDefault();
        }
        return;
      }

      const key = event.key.toLowerCase();
      const isRedoShortcut = (key === 'z' && event.shiftKey) || key === 'y';
      const isUndoShortcut = key === 'z' && !event.shiftKey;
      // A text field on a card that nothing was typed into yet has no undo of its own:
      // Ctrl+Z / Ctrl+Y there undo and redo the planner's changes.
      const historyTarget = !isEditableTarget(event.target) || isUntouchedTextField(event.target);

      // All other shortcuts are blocked when an input/textarea is focused
      // or any Radix dialog/popover is open. (Enter and Backspace are
      // handled inline on the title inputs and are unaffected by this guard.)
      if (!historyTarget) return;
      if (isRadixOverlayOpen()) return;

      if (isRedoShortcut && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault();
        onRedo();
        return;
      }

      if (isUndoShortcut && (event.metaKey || event.ctrlKey) && !event.altKey) {
        event.preventDefault();
        onUndo();
        return;
      }

      // Everything else never fires from a field.
      if (isEditableTarget(event.target)) return;

      // Live Mode: → / PageDown and ← / PageUp, also with character keys off (presenter clickers).
      const plainKey = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
      const ownsArrows = event.target instanceof Element && event.target.closest(ARROW_KEY_SELECTOR);
      if (live && plainKey && !ownsArrows) {
        if (event.key === 'ArrowRight' || event.key === 'PageDown') {
          event.preventDefault();
          live.onNext();
          return;
        }
        if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
          event.preventDefault();
          live.onPrevious();
          return;
        }
      }

      if (!characterKeysEnabled) return;

      // Meta/Ctrl/Alt combinations are reserved for browser shortcuts, except
      // Alt+key while the Alt overlay shows that very key. Shift, Space and Esc
      // stay out: Alt+Shift, Alt+Space and Alt+Esc belong to Windows.
      const isAltChord = event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey
        && Boolean(isAltChordActive?.());
      if ((event.metaKey || event.ctrlKey || event.altKey) && !isAltChord) return;

      // By character: "?" sits on a different key in every layout.
      if (event.key === '?') {
        event.preventDefault();
        onShowHelp();
        return;
      }

      // Live Mode, by character: on US layouts "+" comes with Shift.
      if (live && !isAltChord && (event.key === '+' || event.key === '-')) {
        event.preventDefault();
        if (event.key === '+') live.onExtend1();
        else live.onShorten1();
        return;
      }

      // Shift-modified keys (date / start-time / share popovers, days).
      if (event.shiftKey) {
        if (key === 's') {
          event.preventDefault();
          onOpenStartTime();
          return;
        }
        if (key === 'd') {
          event.preventDefault();
          onOpenDate();
          return;
        }
        if (key === 'c') {
          event.preventDefault();
          onOpenShare();
          return;
        }
        if (key === 'v') {
          if (!onOpenHistory) return;
          event.preventDefault();
          onOpenHistory();
          return;
        }
        if (key === 't') {
          event.preventDefault();
          onAddDay();
          return;
        }
        // By physical key: the character of Shift+digit depends on the keyboard layout.
        const dayNumber = /^Digit([1-9])$/.exec(event.code)?.[1];
        const dayId = dayNumber ? dayIds[Number(dayNumber) - 1] : undefined;
        if (dayId) {
          event.preventDefault();
          onSelectDay(dayId);
        }
        return;
      }

      // Bare keys (no modifiers).
      if (event.key === 'Enter' && !isAltChord) {
        // Enter activates the focused control; held down it would add a block per repeat.
        if (event.repeat || event.isComposing) return;
        if (event.target instanceof Element && event.target.closest(INTERACTIVE_SELECTOR)) return;
        event.preventDefault();
        onAppendBlock();
        return;
      }
      const bareKey = isAltChord ? getAltChordKey(event, key) : key;
      if (bareKey === 'n') {
        event.preventDefault();
        onAddBlock();
        return;
      }
      if (bareKey === 'g') {
        event.preventDefault();
        onAddGroup();
        return;
      }
      if (bareKey === 'b') {
        event.preventDefault();
        onAddBreakout();
        return;
      }
      if (bareKey === ' ') {
        // Space activates the focused control (or scrolls a focused link).
        // It must not toggle Live Mode while selecting a color, clicking a
        // button, or operating a keyboard drag handle.
        if (event.target instanceof Element && event.target.closest(INTERACTIVE_SELECTOR)) return;
        if (onTogglePlayMode() !== false) event.preventDefault();
        return;
      }
      if (bareKey === 't') {
        event.preventDefault();
        onFocusSessionTitle();
        return;
      }
      const tool = TOOL_KEYS[bareKey];
      if (tool) {
        if (!onOpenTool) return;
        event.preventDefault();
        onOpenTool(tool);
        return;
      }
      const liveKeys: Record<string, () => void> = live
        ? { e: live.onExtend5, p: live.onTogglePause, j: live.onOpenJump, f: live.onTogglePresenter }
        : {};
      const liveKey = liveKeys[bareKey];
      if (liveKey) {
        event.preventDefault();
        liveKey();
        return;
      }
      if (bareKey === 'd') {
        event.preventDefault();
        onFocusSessionDescription();
        return;
      }

      // Digit 1-9 → nth category in the order of „Hinzufügen“.
      if (event.code.startsWith('Digit') && event.code.length === 6) {
        const digit = Number(event.code.slice(5));
        if (Number.isInteger(digit) && digit >= 1 && digit <= 9) {
          const blockType = blockTypes[digit - 1];
          if (blockType) {
            event.preventDefault();
            onAddBlockOfType(blockType.id);
          }
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    enabled,
    blockTypes,
    onAddBlock,
    onAppendBlock,
    onAddGroup,
    onAddBreakout,
    onAddBlockOfType,
    onTogglePlayMode,
    onOpenTool,
    onFocusSessionTitle,
    onFocusSessionDescription,
    onOpenStartTime,
    onOpenDate,
    onOpenShare,
    onOpenHistory,
    dayIds,
    onSelectDay,
    onAddDay,
    onUndo,
    onRedo,
    onShowHelp,
    isAltChordActive,
    live,
    characterKeysEnabled,
  ]);
};
