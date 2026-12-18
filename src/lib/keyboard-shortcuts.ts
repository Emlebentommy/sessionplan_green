/**
 * keyboard-shortcuts — Registry of the planner's keyboard shortcuts.
 *
 * Role: Single description of every shortcut for the help dialog, the Alt
 *       overlay, tooltips and `aria-keyshortcuts`. The key handling itself
 *       lives in useKeyboardShortcuts; keyboardShortcuts.test.ts fires every
 *       entry at that hook so the two cannot drift apart.
 */
import { isMacPlatform } from '@/lib/domUtils';

export type ShortcutId =
  | 'addBlock'
  | 'appendBlock'
  | 'addGroup'
  | 'addBreakout'
  | 'addBlockOfType'
  | 'focusTitle'
  | 'focusDescription'
  | 'openStartTime'
  | 'openDate'
  | 'openShare'
  | 'openHistory'
  | 'togglePlayMode'
  | 'openAddTool'
  | 'openPeopleTool'
  | 'openSetupTool'
  | 'selectDay'
  | 'addDay'
  | 'undo'
  | 'redo'
  | 'showHelp'
  | 'showHints'
  | 'liveNext'
  | 'livePrevious'
  | 'liveExtend1'
  | 'liveShorten1'
  | 'liveExtend5'
  | 'livePause'
  | 'liveJump'
  | 'livePresenter';

export type ShortcutGroup = 'create' | 'tools' | 'session' | 'live' | 'days' | 'editing' | 'help';

export interface ShortcutDefinition {
  id: ShortcutId;
  group: ShortcutGroup;
  /** Key tokens in press order. `DIGIT` stands for the digits 1-9. */
  keys: readonly string[];
  /** Not a character-key shortcut, so it survives the "shortcuts off" setting. */
  alwaysActive?: boolean;
  /** Another key that does the same (e.g. a presenter clicker's PageDown for →). */
  altKeys?: readonly string[];
}

const DIGIT = 'DIGIT';

export const SHORTCUTS: readonly ShortcutDefinition[] = [
  { id: 'addBlock', group: 'create', keys: ['N'] },
  { id: 'appendBlock', group: 'create', keys: ['Enter'] },
  { id: 'addGroup', group: 'create', keys: ['G'] },
  { id: 'addBreakout', group: 'create', keys: ['B'] },
  { id: 'addBlockOfType', group: 'create', keys: [DIGIT] },
  // The tool bar's panels (editors): Hinzufügen, Mitwirkende, Session einrichten.
  { id: 'openAddTool', group: 'tools', keys: ['H'] },
  { id: 'openPeopleTool', group: 'tools', keys: ['M'] },
  { id: 'openSetupTool', group: 'tools', keys: ['S'] },
  { id: 'focusTitle', group: 'session', keys: ['T'] },
  { id: 'focusDescription', group: 'session', keys: ['D'] },
  { id: 'openDate', group: 'session', keys: ['Shift', 'D'] },
  { id: 'openStartTime', group: 'session', keys: ['Shift', 'S'] },
  { id: 'openShare', group: 'session', keys: ['Shift', 'C'] },
  // „V“ for Verlauf/Versionen; editors of a stored session only.
  { id: 'openHistory', group: 'session', keys: ['Shift', 'V'] },
  { id: 'togglePlayMode', group: 'session', keys: ['Space'] },
  { id: 'liveNext', group: 'live', keys: ['ArrowRight'], altKeys: ['PageDown'], alwaysActive: true },
  { id: 'livePrevious', group: 'live', keys: ['ArrowLeft'], altKeys: ['PageUp'], alwaysActive: true },
  { id: 'liveExtend1', group: 'live', keys: ['+'] },
  { id: 'liveShorten1', group: 'live', keys: ['-'] },
  { id: 'liveExtend5', group: 'live', keys: ['E'] },
  { id: 'livePause', group: 'live', keys: ['P'] },
  { id: 'liveJump', group: 'live', keys: ['J'] },
  { id: 'livePresenter', group: 'live', keys: ['F'] },
  { id: 'selectDay', group: 'days', keys: ['Shift', DIGIT] },
  { id: 'addDay', group: 'days', keys: ['Shift', 'T'] },
  { id: 'undo', group: 'editing', keys: ['Mod', 'Z'], alwaysActive: true },
  { id: 'redo', group: 'editing', keys: ['Mod', 'Shift', 'Z'], alwaysActive: true },
  { id: 'showHelp', group: 'help', keys: ['?'] },
  { id: 'showHints', group: 'help', keys: ['Alt'] },
];

export const SHORTCUT_GROUPS: readonly ShortcutGroup[] = ['create', 'tools', 'session', 'live', 'days', 'editing', 'help'];

const byId = new Map(SHORTCUTS.map((shortcut) => [shortcut.id, shortcut]));

export const getShortcut = (id: ShortcutId): ShortcutDefinition => byId.get(id)!;

type Translate = (key: string) => string;

/** The Alt key as people know it on this platform. */
export const getAltKeyLabel = (): string => (isMacPlatform() ? '⌥ Option' : 'Alt');

const keyLabel = (key: string, t: Translate, digit?: number): string => {
  if (key === DIGIT) return digit === undefined ? '1–9' : String(digit);
  if (key === 'Mod') return isMacPlatform() ? '⌘' : 'Ctrl';
  if (key === 'Space') return t('shortcuts.keys.space');
  if (key === 'Alt') return getAltKeyLabel();
  if (key === 'ArrowRight') return '→';
  if (key === 'ArrowLeft') return '←';
  if (key === 'PageDown') return t('shortcuts.keys.pageDown');
  if (key === 'PageUp') return t('shortcuts.keys.pageUp');
  if (key === '-') return '−';
  return key;
};

/** Keys as shown to people. Without `digit`, the digit token reads "1–9". */
export const getShortcutKeyLabels = (id: ShortcutId, t: Translate, digit?: number): string[] =>
  getShortcut(id).keys.map((key) => keyLabel(key, t, digit));

/** The alternative key of a shortcut as shown to people, or null. */
export const getShortcutAltKeyLabels = (id: ShortcutId, t: Translate): string[] | null =>
  getShortcut(id).altKeys?.map((key) => keyLabel(key, t)) ?? null;

export const formatShortcut = (id: ShortcutId, t: Translate, digit?: number): string =>
  getShortcutKeyLabels(id, t, digit).join('+');

/** Tight form for the overlay, where neighbouring icon buttons leave little room.
 *  "Leertaste" would run into the undo keycap, so Space keeps its short name. */
export const formatShortcutCompact = (id: ShortcutId, t: Translate, digit?: number): string =>
  getShortcut(id).keys.includes('Space')
    ? 'Space'
    : formatShortcut(id, t, digit).replace('Shift+', '⇧').replace('⌘+', '⌘');

const ariaKeys = (keys: readonly string[], digit?: number): string =>
  keys.map((key) => {
    if (key === DIGIT) return String(digit ?? 1);
    if (key === 'Mod') return isMacPlatform() ? 'Meta' : 'Control';
    if (key === 'Esc') return 'Escape';
    // "+" separates keys in this attribute.
    if (key === '+') return 'Plus';
    if (key === '-') return 'Minus';
    return key;
  }).join('+');

/** Value for `aria-keyshortcuts` (alternatives separated by a space). */
export const getAriaKeyShortcuts = (id: ShortcutId, digit?: number): string => {
  const { keys, altKeys } = getShortcut(id);
  return altKeys ? `${ariaKeys(keys, digit)} ${ariaKeys(altKeys)}` : ariaKeys(keys, digit);
};

/**
 * True when the event's target takes typed text, so shortcuts must not fire.
 * Also the focusable previews of the text fields on cards
 * (`[data-inline-text]`, CardTextField): a key there opens their editor, and
 * Escape only leaves the field.
 */
export const isEditableTarget = (target: EventTarget | null): boolean => {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return target.isContentEditable || target.closest('[data-inline-text]') !== null;
};

/**
 * A text field on a card that got the focus but was not typed into yet
 * (`data-untouched`, CardTextField): its own undo history is empty, so
 * Ctrl+Z / Ctrl+Y there undo and redo the planner's changes.
 */
export const isUntouchedTextField = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement && target.hasAttribute('data-untouched');

/** True while a dialog, popover or menu owns the keyboard. Tooltips share the
 *  popper wrapper but only describe what is under the pointer, so they don't count. */
export const isRadixOverlayOpen = (): boolean => {
  if (document.querySelector('[role="dialog"][data-state="open"]')) return true;
  return Array.from(document.querySelectorAll('[data-radix-popper-content-wrapper]'))
    .some((wrapper) => !wrapper.querySelector('[role="tooltip"]'));
};
