/**
 * usePlannerHistory — „Verlauf und Versionen“ in the planner: whether it is
 * offered, the sheet's state (open, tab, focused version), the lazily loaded
 * sheet itself, and everything around a restore that the planner shows:
 *
 * - offered only to editors and the owner of a stored session, and only when
 *   the server announces the feature (`auth/state.features.history`); the
 *   sheet closes when the write access goes;
 * - „Im Plan zeigen“: closes the sheet, switches the day, expands the
 *   containers and shows the item (lib/itemReveal);
 * - the toast after an own restore („… wiederhergestellt.“ with „Rückgängig“ =
 *   restoring the „Vor Wiederherstellung“ version), dismissed by the next edit;
 * - the notice when someone else restored a version (`restoreNotice`);
 * - coming back from a preview (router state): reopen on that version, or
 *   announce the restore made there.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { useLocale } from '@/contexts/LocaleContext';
import { useIsMobile } from '@/hooks/use-mobile';
import { useOnline } from '@/hooks/useOnline';
import type { RestoreOutcome } from '@/hooks/useWorkshop';
import type { FlushResult, IncomingUpdate } from '@/hooks/useWorkshopServerSync';
import type { LastRestore, RestoreResult, SavedVersion, VersionRef } from '@/lib/api/types';
import { findAncestorIds, revealItemInDom } from '@/lib/itemReveal';
import { createModuleLoader, useLoadedModule } from '@/lib/lazy-module';
import { findDayIdOfItem, getDay } from '@/lib/workshop-days';
import type { SyncFailureReason } from '@/lib/workshopServer';
import type { WorkshopData } from '@/types/workshop';
import { historyErrorMessage, type HistoryWriteState } from './historyErrors';
import { safeT, versionSentenceLabel, versionTitleLabel, type HistoryT } from './historyFormat';
import { readHistoryRouterState } from './historyRouterState';
import type { HistoryTab } from './useSessionHistory';

const historySheetLoader = createModuleLoader(() => import('./HistorySheet'));

/** The restore toast stays a while: there is time to look before undoing. */
const RESTORED_TOAST_MS = 10_000;
const RESTORE_NOTICE_MS = 8_000;

export interface UsePlannerHistoryArgs {
  /** The stored session (null for links, snapshots and version previews). */
  sessionId: string | null;
  canEdit: boolean;
  /** `auth/state.features.history`. */
  enabled: boolean;
  isLoading: boolean;
  plan: WorkshopData;
  dayIds: readonly string[];
  activeDayId: string;
  selectDay: (dayId: string) => void;
  ownerName: string | null;
  currentUserId: number | null;
  hiddenFieldCount: number;
  liveRunning: boolean;
  incomingUpdate: IncomingUpdate | null;
  syncFailureReason: SyncFailureReason | null;
  hasUnsyncedChanges: boolean;
  isReplacing: boolean;
  flushPendingSave: () => Promise<FlushResult>;
  restoreVersion: (versionId: number) => Promise<RestoreOutcome>;
  subscribeServerVersion: (listener: (version: number) => void) => () => void;
  pollNow: () => Promise<void>;
  restoreNotice: LastRestore | null;
  clearRestoreNotice: () => void;
  /** Key of the latest undoable change: a new one dismisses the restore toast. */
  latestUndoKey: string | null;
  onDownloadJson: () => void;
}

export interface PlannerHistory {
  /** Offered here (editors of a stored session on a server that has it). */
  available: boolean;
  isOpen: boolean;
  /** Opens the sheet (on a tab); `fromSidebar` returns the focus to the visible opener on close. */
  openHistory: (tab?: HistoryTab, options?: { fromSidebar?: boolean }) => void;
  /** Rendered once loaded (it stays mounted, so its data survives closing). */
  sheet: ReactNode;
  writeState: HistoryWriteState;
}

/** The control that opened the sheet when it came from the sidebar (which is gone by then). */
const visibleOpener = (): HTMLElement | null => {
  const candidates = ['[data-history-trigger]', '[data-planner-menu]'];
  for (const selector of candidates) {
    const element = document.querySelector<HTMLElement>(selector);
    if (element && element.getClientRects().length > 0) return element;
  }
  return null;
};

export function usePlannerHistory(args: UsePlannerHistoryArgs): PlannerHistory {
  const {
    sessionId, canEdit, enabled, isLoading, plan, dayIds, activeDayId, selectDay, ownerName, currentUserId, hiddenFieldCount,
    liveRunning, incomingUpdate, syncFailureReason, hasUnsyncedChanges, isReplacing, flushPendingSave, restoreVersion,
    subscribeServerVersion, pollNow, restoreNotice, clearRestoreNotice, latestUndoKey, onDownloadJson,
  } = args;
  const { t: translate } = useTranslation(['history', 'common']);
  // Names and version labels are inserted as plain text, never read by i18next.
  const t = useMemo(() => safeT(translate as unknown as HistoryT), [translate]);
  const { dateLocale } = useLocale();
  const online = useOnline();
  const available = !!sessionId && canEdit && enabled;
  const [open, setOpen] = useState(false);
  const isMobile = useIsMobile();
  // The side sheet (md+) covers the top-right toasts' place: toasts shown while it is open go bottom-left.
  const sideSheetOpenRef = useRef(false);
  sideSheetOpenRef.current = open && available && !isMobile;
  const [tab, setTab] = useState<HistoryTab>('activity');
  const [focusVersionId, setFocusVersionId] = useState<number | null>(null);
  const HistorySheet = useLoadedModule(historySheetLoader, open)?.HistorySheet;
  const revealingRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const openHistory = useCallback((nextTab?: HistoryTab, options?: { fromSidebar?: boolean }) => {
    if (!available) return;
    returnFocusRef.current = options?.fromSidebar ? visibleOpener() : null;
    if (nextTab) setTab(nextTab);
    setOpen(true);
  }, [available]);

  // The write access went (or the session is not editable any more): the sheet closes.
  useEffect(() => {
    if (!available && open) setOpen(false);
  }, [available, open]);

  const writeState: HistoryWriteState = isReplacing
    ? 'busy'
    : incomingUpdate
      ? 'conflict'
      : syncFailureReason === 'rejected'
        ? 'rejected'
        : !online
          ? 'offline'
          : syncFailureReason === 'server' || syncFailureReason === 'deleted'
            ? 'failing'
            : syncFailureReason
              ? 'readOnly'
              : hasUnsyncedChanges ? 'saving' : 'ready';

  // ── „Im Plan zeigen“ ──
  const planRef = useRef(plan);
  planRef.current = plan;
  const hasItem = useCallback((itemId: string) => findDayIdOfItem(planRef.current, itemId) !== null, []);
  // Recreated with the plan, so the sheet's lines re-check what still exists.
  const hasItemNow = useCallback((itemId: string) => hasItem(itemId), [hasItem, plan]); // eslint-disable-line react-hooks/exhaustive-deps
  const hasDay = useCallback((dayId: string) => dayIds.includes(dayId), [dayIds]);

  const revealItem = useCallback((itemId: string) => {
    const current = planRef.current;
    const dayId = findDayIdOfItem(current, itemId);
    if (!dayId) return;
    revealingRef.current = true;
    setOpen(false);
    if (dayId !== activeDayId) selectDay(dayId);
    const ancestors = findAncestorIds(getDay(current, dayId).items, itemId) ?? [];
    void revealItemInDom(itemId, ancestors);
  }, [activeDayId, selectDay]);

  const handleCloseAutoFocus = useCallback((event: Event) => {
    if (revealingRef.current) {
      revealingRef.current = false;
      event.preventDefault();
      return;
    }
    const opener = returnFocusRef.current;
    returnFocusRef.current = null;
    if (opener?.isConnected) {
      event.preventDefault();
      opener.focus();
    }
  }, []);

  // ── Toasts around a restore ──
  const restoredToastRef = useRef<string | number | null>(null);
  // Armed once the cleared history shows (no undoable change): the next change dismisses the toast.
  const toastArmedRef = useRef(false);
  const restoreRef = useRef(restoreVersion);
  restoreRef.current = restoreVersion;

  const showRestoredToast = useCallback((version: VersionRef, beforeRestoreId: number | null, unchanged: boolean) => {
    const label = versionTitleLabel(version, dateLocale, t);
    if (restoredToastRef.current !== null) toast.dismiss(restoredToastRef.current);
    if (unchanged) {
      toast.info(t('restore.unchanged'));
      restoredToastRef.current = null;
      return;
    }
    const undo = async () => {
      const outcome = await restoreRef.current(beforeRestoreId!);
      if (outcome.status === 'restored') toast.success(t('restore.undone'));
      else if (outcome.status === 'failed') toast.error(historyErrorMessage(outcome.error, t, 'restore'));
      else toast.error(t('restore.uncertainFailed'));
    };
    restoredToastRef.current = toast.success(t('restore.done', { label }), {
      duration: RESTORED_TOAST_MS,
      // Not over the sheet's tabs (top right) while it is open beside the plan.
      ...(sideSheetOpenRef.current && { position: 'bottom-left' as const }),
      // Dialogs disable pointer events on the page; the action must stay clickable.
      style: { pointerEvents: 'auto' },
      ...(beforeRestoreId !== null && { action: { label: t('restore.undo'), onClick: () => void undo() } }),
    });
    toastArmedRef.current = false;
  }, [dateLocale, t]);

  // The next own edit after the restore would make „Rückgängig“ throw it away: the toast goes.
  useEffect(() => {
    if (restoredToastRef.current === null) return;
    if (latestUndoKey === null) {
      toastArmedRef.current = true;
    } else if (toastArmedRef.current) {
      toast.dismiss(restoredToastRef.current);
      restoredToastRef.current = null;
    }
  });

  const handleRestored = useCallback((version: SavedVersion, result: RestoreResult | null) => {
    showRestoredToast(version, result && !result.unchanged ? result.beforeRestore.id : null, !!result?.unchanged);
  }, [showRestoredToast]);

  // Someone else (or this person in another tab) restored a version.
  useEffect(() => {
    if (!restoreNotice) return;
    const label = versionSentenceLabel(restoreNotice.version, dateLocale, t);
    const by = restoreNotice.by;
    const app = restoreNotice.via === 'mcp' ? restoreNotice.app?.name ?? null : null;
    const message = by && by.id === currentUserId
      ? t('restore.byYou', { label })
      : app
        ? t('restore.byOtherViaApp', { name: by?.name ?? t('deletedAccount'), label, app })
        : t('restore.byOther', { name: by?.name ?? t('deletedAccount'), label });
    toast.info(message, { duration: RESTORE_NOTICE_MS });
    clearRestoreNotice();
  }, [restoreNotice, currentUserId, dateLocale, t, clearRestoreNotice]);

  // ── Coming back from a preview (router state, read once) ──
  const location = useLocation();
  const [pendingRouterState, setPendingRouterState] = useState(() => readHistoryRouterState(location.state));
  useEffect(() => {
    if (!readHistoryRouterState(window.history.state?.usr)) return;
    const { usr: _usr, ...state } = window.history.state ?? {};
    window.history.replaceState(state, '', window.location.href);
  }, []);
  useEffect(() => {
    if (!pendingRouterState || isLoading) return;
    setPendingRouterState(null);
    if (!available) return;
    if (pendingRouterState.history) {
      setTab(pendingRouterState.history.tab);
      setFocusVersionId(pendingRouterState.history.versionId ?? null);
      setOpen(true);
    }
    if (pendingRouterState.restored) {
      showRestoredToast(pendingRouterState.restored.version, pendingRouterState.restored.beforeRestoreId, false);
    }
  }, [pendingRouterState, isLoading, available, showRestoredToast]);

  const onFocusVersionDone = useCallback(() => setFocusVersionId(null), []);
  const onForbidden = useCallback(() => {
    void pollNow();
  }, [pollNow]);

  const sheet = sessionId && HistorySheet ? (
    <HistorySheet
      open={open && available}
      onOpenChange={setOpen}
      tab={tab}
      onTabChange={setTab}
      sessionId={sessionId}
      focusVersionId={focusVersionId}
      onFocusVersionDone={onFocusVersionDone}
      ownerName={ownerName}
      currentUserId={currentUserId}
      hiddenFieldCount={hiddenFieldCount}
      liveRunning={liveRunning}
      writeState={writeState}
      hasItem={hasItemNow}
      hasDay={hasDay}
      onRevealItem={revealItem}
      onSelectDay={selectDay}
      flushPendingSave={flushPendingSave}
      restoreVersion={restoreVersion}
      subscribeServerVersion={subscribeServerVersion}
      onForbidden={onForbidden}
      onRestored={handleRestored}
      onDownloadJson={onDownloadJson}
      onCloseAutoFocus={handleCloseAutoFocus}
    />
  ) : null;

  return { available, isOpen: open && available, openHistory, sheet, writeState };
}
