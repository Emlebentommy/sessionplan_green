/**
 * HistorySheet — „Verlauf“ of a session: the activity log („Aktivität“) and
 * the saved versions („Versionen“), as a side sheet on larger screens and a
 * bottom drawer on phones. Editors and the owner only (the planner offers it
 * only to them; the API answers everyone else 403/404).
 *
 * Loaded on first open and kept mounted by the planner: its data
 * (useSessionHistory) survives closing; only the content unmounts.
 */
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Drawer, DrawerContent, DrawerDescription, DrawerTitle } from '@/components/primitives/drawer';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/primitives/sheet';
import { Tabs } from '@/components/primitives/tabs';
import { useLocale } from '@/contexts/LocaleContext';
import { useIsMobile } from '@/hooks/use-mobile';
import { useNow } from '@/hooks/useNow';
import type { RestoreOutcome } from '@/hooks/useWorkshop';
import type { FlushResult } from '@/hooks/useWorkshopServerSync';
import type { RestoreResult, SavedVersion } from '@/lib/api/types';
import { ActivityPanel } from './ActivityPanel';
import type { ChangeTarget } from './activityText';
import type { HistoryWriteState } from './historyErrors';
import { safeT, type HistoryT } from './historyFormat';
import { RestoreVersionDialog } from './RestoreVersionDialog';
import { useSessionHistory, type HistoryTab } from './useSessionHistory';
import { VersionsPanel } from './VersionsPanel';

export interface HistorySheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  tab: HistoryTab;
  onTabChange: (tab: HistoryTab) => void;
  sessionId: string;
  /** Version row to focus on the „Versionen“ tab (coming back from its preview). */
  focusVersionId: number | null;
  onFocusVersionDone: () => void;
  ownerName: string | null;
  currentUserId: number | null;
  /** Fields hidden from this person (the restore dialog says they stay). */
  hiddenFieldCount: number;
  /** A shared Live Mode run is active (the restore dialog warns). */
  liveRunning: boolean;
  writeState: HistoryWriteState;
  hasItem: (itemId: string) => boolean;
  hasDay: (dayId: string) => boolean;
  /** „Im Plan zeigen“ of an item line (the planner closes the sheet and shows it). */
  onRevealItem: (itemId: string) => void;
  onSelectDay: (dayId: string) => void;
  flushPendingSave: () => Promise<FlushResult>;
  restoreVersion: (versionId: number) => Promise<RestoreOutcome>;
  subscribeServerVersion: (listener: (version: number) => void) => () => void;
  /** A history request answered 403: the planner re-reads the permission. */
  onForbidden: () => void;
  /** A restore went through (the planner shows the toast with „Rückgängig“). */
  onRestored: (version: SavedVersion, result: RestoreResult | null) => void;
  onDownloadJson: () => void;
  /** Lets the planner keep the focus where a reveal put it, or send it to the opener. */
  onCloseAutoFocus?: (event: Event) => void;
}

export function HistorySheet({
  open,
  onOpenChange,
  tab,
  onTabChange,
  sessionId,
  focusVersionId,
  onFocusVersionDone,
  ownerName,
  currentUserId,
  hiddenFieldCount,
  liveRunning,
  writeState,
  hasItem,
  hasDay,
  onRevealItem,
  onSelectDay,
  flushPendingSave,
  restoreVersion,
  subscribeServerVersion,
  onForbidden,
  onRestored,
  onDownloadJson,
  onCloseAutoFocus,
}: HistorySheetProps) {
  const { t: translate } = useTranslation(['history', 'common', 'fields']);
  // Titles and names are inserted as plain text, never read by i18next.
  const t = useMemo(() => safeT(translate as unknown as HistoryT), [translate]);
  const { dateLocale } = useLocale();
  const isMobile = useIsMobile();
  const now = useNow(60_000, open);
  const history = useSessionHistory({ sessionId, open, tab, subscribeServerVersion, onForbidden });
  const [restoring, setRestoring] = useState<SavedVersion | null>(null);
  // A version line of the activity log: show that row on the other tab.
  const [versionToFocus, setVersionToFocus] = useState<number | null>(null);
  const focusId = focusVersionId ?? versionToFocus;
  const handleFocusDone = useCallback(() => {
    setVersionToFocus(null);
    onFocusVersionDone();
  }, [onFocusVersionDone]);

  const versionIds = history.versions.versions;
  const hasVersion = useCallback((versionId: number) => versionIds.some((version) => version.id === versionId), [versionIds]);

  const showTarget = useCallback((target: NonNullable<ChangeTarget>) => {
    if (target.kind === 'item') onRevealItem(target.itemId);
    else if (target.kind === 'day') {
      onSelectDay(target.dayId);
      onOpenChange(false);
    } else {
      setVersionToFocus(target.versionId);
      onTabChange('versions');
    }
  }, [onRevealItem, onSelectDay, onOpenChange, onTabChange]);

  const handleRestored = useCallback((result: RestoreResult | null) => {
    const version = restoring;
    if (result) history.addVersions([result.beforeRestore, result.restored]);
    history.refreshAll();
    if (version) onRestored(version, result);
  }, [restoring, history, onRestored]);

  const body = (
    <Tabs<HistoryTab>
      items={[
        { value: 'activity', label: t('tabs.activity') },
        { value: 'versions', label: t('tabs.versions') },
      ]}
      value={tab}
      onValueChange={onTabChange}
      label={t('tabs.label')}
      listClassName="mx-4 grid shrink-0 grid-cols-2"
      panelClassName="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4"
      renderPanel={(value) => (value === 'activity' ? (
        <ActivityPanel
          history={history}
          t={t}
          locale={dateLocale}
          now={now}
          currentUserId={currentUserId}
          hasItem={hasItem}
          hasDay={hasDay}
          hasVersion={hasVersion}
          onShowTarget={showTarget}
        />
      ) : (
        <VersionsPanel
          history={history}
          sessionId={sessionId}
          t={t}
          locale={dateLocale}
          now={now}
          writeState={writeState}
          focusVersionId={focusId}
          onFocusVersionDone={handleFocusDone}
          flushPendingSave={flushPendingSave}
          onRestore={setRestoring}
        />
      ))}
    />
  );

  const restoreDialog = restoring && (
    <RestoreVersionDialog
      open
      onOpenChange={(next) => !next && setRestoring(null)}
      sessionId={sessionId}
      version={restoring}
      ownerName={ownerName}
      hiddenFieldCount={hiddenFieldCount}
      liveRunning={liveRunning}
      writeState={writeState}
      onDownloadJson={onDownloadJson}
      restore={() => restoreVersion(restoring.id)}
      onRestored={handleRestored}
      onGone={() => history.forgetVersion(restoring.id)}
      onForbidden={onForbidden}
    />
  );

  if (isMobile) {
    return (
      <>
        <Drawer open={open} onOpenChange={onOpenChange}>
          <DrawerContent className="h-[92dvh] max-h-[92dvh] print:hidden" onCloseAutoFocus={onCloseAutoFocus} data-history-sheet="">
            <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-3">
              <DrawerTitle>{t('title')}</DrawerTitle>
            </div>
            <DrawerDescription className="sr-only">{t('description')}</DrawerDescription>
            {body}
          </DrawerContent>
        </Drawer>
        {restoreDialog}
      </>
    );
  }

  return (
    <>
      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent onCloseAutoFocus={onCloseAutoFocus} data-history-sheet="">
          <div className="flex items-center gap-2 px-4 pb-3 pt-4 pr-12">
            <SheetTitle className="text-lg font-semibold leading-none tracking-tight">{t('title')}</SheetTitle>
          </div>
          <SheetDescription className="sr-only">{t('description')}</SheetDescription>
          {body}
        </SheetContent>
      </Sheet>
      {restoreDialog}
    </>
  );
}
