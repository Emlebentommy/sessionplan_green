/**
 * usePlannerShortcuts — Connects the planner's keyboard shortcuts and the Alt
 * overlay to their actions. A read-only plan keeps only the shortcuts that
 * change nothing: Live Mode, switching days, sharing/export, help and closing
 * („Verlauf und Versionen“ is for editors of a stored session only).
 * The Live Mode keys are passed in while Live Mode runs (already limited to
 * what this person may do with the run).
 */
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useAltShortcutHints } from '@/hooks/useAltShortcutHints';
import { useKeyboardShortcuts, type LiveShortcutHandlers } from '@/hooks/useKeyboardShortcuts';
import { useKeyboardShortcutsEnabled } from '@/hooks/useKeyboardShortcutsEnabled';
import { focusLastBlockTitleInput, focusSessionElement, focusSessionInput, scrollToLastBlock } from '@/lib/domUtils';
import { createNewBlock, createNewBreakout, createNewGroup } from '@/lib/workshopUtils';
import { MAX_DAYS, type BlockType, type WorkshopItem } from '@/types/workshop';

const focusSessionTitle = () => focusSessionInput('data-session-title-input');
const focusSessionDescription = () => focusSessionElement('data-session-description');
const clickTrigger = (selector: string) => document.querySelector<HTMLElement>(selector)?.click();
const openDatePicker = () => clickTrigger('[data-date-trigger]');
const openSharePopover = () => clickTrigger('[data-share-trigger]');
const ignore = () => {};

interface UsePlannerShortcutsArgs {
  blockTypes: BlockType[];
  dayIds: string[];
  planHasItems: boolean;
  isAvailable: boolean;
  /** Only shortcuts that change nothing work. */
  readOnly?: boolean;
  isPlayModeActive: boolean;
  /**
   * The running Live Mode is shared and controlled by this person: Space does
   * not stop it (a stray key would end it for everyone); the bar does.
   */
  isPlayModeSharedControl?: boolean;
  activatePlayMode: () => void;
  deactivatePlayMode: () => void;
  /** Live Mode keys while it runs; null otherwise. */
  liveShortcuts?: LiveShortcutHandlers | null;
  addItem: (item: Omit<WorkshopItem, 'id'>) => void;
  addBlockOfType: (blockTypeId: string) => void;
  addDay: () => string | null;
  selectDay: (dayId: string) => void;
  closeSession: () => void;
  openStartTime: () => void;
  /** Opens „Verlauf und Versionen“; absent where it is not offered (read-only, no session, older server). */
  openHistory?: () => void;
  undo: () => void;
  redo: () => void;
}

interface PlannerShortcuts {
  addBlock: () => void;
  shortcutsHelpOpen: boolean;
  setShortcutsHelpOpen: (open: boolean) => void;
  showShortcutsHelpFromSettings: () => void;
  altHintsVisible: boolean;
}

export const usePlannerShortcuts = ({
  blockTypes,
  dayIds,
  planHasItems,
  isAvailable,
  readOnly = false,
  isPlayModeActive,
  isPlayModeSharedControl = false,
  activatePlayMode,
  deactivatePlayMode,
  liveShortcuts = null,
  addItem,
  addBlockOfType,
  addDay,
  selectDay,
  closeSession,
  openStartTime,
  openHistory,
  undo,
  redo,
}: UsePlannerShortcutsArgs): PlannerShortcuts => {
  const { t } = useTranslation('common');
  const [shortcutsHelpOpen, setShortcutsHelpOpen] = useState(false);
  const keyboardShortcutsEnabled = useKeyboardShortcutsEnabled();
  const altHints = useAltShortcutHints(isAvailable && keyboardShortcutsEnabled);

  // Add a generic (untyped) item to the end of the root timeline.
  const addBlock = useCallback(() => {
    addItem(createNewBlock(t));
  }, [addItem, t]);

  // Enter: like N, then straight into the new block's title so Enter keeps chaining.
  const appendBlock = useCallback(() => {
    addBlock();
    focusLastBlockTitleInput();
    scrollToLastBlock();
  }, [addBlock]);

  const addGroup = useCallback(() => {
    addItem(createNewGroup(t));
  }, [addItem, t]);

  const addBreakout = useCallback(() => {
    addItem(createNewBreakout(t));
  }, [addItem, t]);

  const togglePlayMode = useCallback((): boolean => {
    if (!isPlayModeActive) {
      activatePlayMode();
      return true;
    }
    if (isPlayModeSharedControl) return false;
    deactivatePlayMode();
    return true;
  }, [isPlayModeActive, isPlayModeSharedControl, activatePlayMode, deactivatePlayMode]);

  const addDayIfPossible = useCallback(() => {
    // Same as the buttons: a further day is only offered once the plan has content.
    if (!planHasItems) return;
    if (!addDay()) toast.error(t('days.maxReached', { count: MAX_DAYS }));
  }, [planHasItems, addDay, t]);

  const showHelp = useCallback((source: 'Settings' | 'Key') => {
    setShortcutsHelpOpen(true);
  }, []);
  const showHelpFromKey = useCallback(() => showHelp('Key'), [showHelp]);

  const editing = <T,>(action: T): T | typeof ignore => (readOnly ? ignore : action);

  useKeyboardShortcuts({
    blockTypes,
    onAddBlock: editing(addBlock),
    onAppendBlock: editing(appendBlock),
    onAddGroup: editing(addGroup),
    onAddBreakout: editing(addBreakout),
    onAddBlockOfType: editing(addBlockOfType),
    onTogglePlayMode: togglePlayMode,
    onCloseSession: closeSession,
    onFocusSessionTitle: editing(focusSessionTitle),
    onFocusSessionDescription: editing(focusSessionDescription),
    onOpenStartTime: editing(openStartTime),
    onOpenDate: editing(openDatePicker),
    onOpenShare: openSharePopover,
    onOpenHistory: readOnly ? undefined : openHistory,
    dayIds,
    onSelectDay: selectDay,
    onAddDay: editing(addDayIfPossible),
    onUndo: editing(undo),
    onRedo: editing(redo),
    onShowHelp: showHelpFromKey,
    isAltChordActive: altHints.isAltChordActive,
    live: liveShortcuts,
    characterKeysEnabled: keyboardShortcutsEnabled,
    enabled: isAvailable,
  });

  return {
    addBlock,
    shortcutsHelpOpen,
    setShortcutsHelpOpen,
    showShortcutsHelpFromSettings: () => showHelp('Settings'),
    altHintsVisible: altHints.visible,
  };
};
