/**
 * HeaderActionButtons — Action button bar rendered beside the WorkshopHeader.
 *
 * Holds undo and redo, the Live Mode toggle, sharing (the share dialog of a
 * stored session, or an export menu where there is none) and the close button.
 * A read-only plan shows the "Nur lesen" badge instead of undo; its (i) opens
 * the view's notice with its action (ReadOnlyBadge). The sidebar menu button
 * only appears where there is a sidebar; next to it, phones get "Tag
 * hinzufügen" for a single-day plan (larger screens have it beside the header).
 * Someone who follows a shared Live Mode run cannot stop it: for them the
 * toggle shows or hides it on this device. Editors of a stored session get
 * „Verlauf und Versionen“ left of sharing (from md up; phones reach it through
 * Menü → Einstellungen, the bar has no room). The preview of a saved version
 * has no Live toggle and its close button leads back to the current version.
 */
import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Braces, CalendarPlus, CopyPlus, Download, Eye, EyeOff, FileSpreadsheet, History, Menu, Play, Printer, Redo2, Share2, Square, Undo2, Users, X } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/primitives/popover';
import { useShortcutLabels } from '@/hooks/useShortcutLabels';
import { cn } from '@/lib/utils';
import { ReadOnlyBadge } from '@/modules/planner/ReadOnlyBadge';
import type { ReadOnlyNoticeContent } from '@/modules/planner/readOnlyNotice';

interface PlayModeControls {
  isActive: boolean;
  activate: () => void;
  deactivate: () => void;
  /** A shared run this person follows: the toggle shows or hides it instead of starting or stopping. */
  isFollowing?: boolean;
}

interface HeaderActionButtonsProps {
  actionBarRef?: Ref<HTMLDivElement>;
  playMode: PlayModeControls;
  canUndo: boolean;
  onUndo: () => void;
  /** Something undone can be redone: shows "Wiederholen" next to undo (touch has no shortcut). */
  canRedo?: boolean;
  onRedo?: () => void;
  /** Opens the sidebar on small screens; absent where there is no sidebar (read-only plan). */
  onMenuClick?: () => void;
  isSidebarCollapsed?: boolean;
  /** Shows the "Nur lesen" badge. */
  isReadOnly?: boolean;
  /** What the badge's (i) explains: the view's notice and its action; null for the general text. */
  readOnlyNotice?: ReadOnlyNoticeContent | null;
  /** The badge's (i) draws attention for a moment (the notice just collapsed by itself). */
  readOnlyPulse?: boolean;
  /** Phones only (below md): adds a further day to a single-day plan. */
  onAddDay?: () => void;
  /** Opens the share dialog of a stored session. Without it, an export menu takes its place. */
  onOpenShare?: () => void;
  /** Shared with people or by link: the share button shows people instead of the share icon. */
  isShared?: boolean;
  /** Exports offered by the export menu (views without a share dialog). */
  onExportJson?: () => void;
  onExportCsv?: () => void;
  /** Leaves the planner for the overview; absent on pages without one. */
  onClose?: () => void;
  /** Name of the close button (default „Session schließen“), e.g. „Zur aktuellen Fassung“ in a version preview. */
  closeLabel?: string;
  /** Opens „Verlauf und Versionen“ (editors of a stored session, from md up). */
  onOpenHistory?: () => void;
  isHistoryOpen?: boolean;
  /** False: no Live Mode toggle (version preview). */
  showLive?: boolean;
  /** An extra entry of the export menu, e.g. „Als neue Session speichern“ in a version preview. */
  exportExtra?: { label: string; onClick: () => void; disabled?: boolean };
}

/** Print, JSON and CSV for views without the share dialog (public link, snapshot, version preview). */
const ExportMenu = ({ onExportJson, onExportCsv, exportExtra }: Pick<HeaderActionButtonsProps, 'onExportJson' | 'onExportCsv' | 'exportExtra'>) => {
  const { t } = useTranslation('common');
  const { withHint, hintAttrs } = useShortcutLabels();

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="gap-2 print:hidden"
          title={withHint(t('planner.exportMenu'), 'openShare')}
          aria-label={t('planner.exportMenu')}
          data-share-trigger
          {...hintAttrs('openShare')}
        >
          <Download className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-60 p-2" align="end">
        <div className="flex flex-col gap-1">
          <Button variant="ghost" size="sm" className="justify-start gap-2" onClick={() => window.print()}>
            <Printer className="h-4 w-4" />
            {t('settings.exportPdf')}
          </Button>
          {onExportJson && (
            <Button variant="ghost" size="sm" className="justify-start gap-2" onClick={onExportJson}>
              <Braces className="h-4 w-4" />
              {t('planner.exportJson')}
            </Button>
          )}
          {onExportCsv && (
            <Button variant="ghost" size="sm" className="justify-start gap-2" onClick={onExportCsv}>
              <FileSpreadsheet className="h-4 w-4" />
              {t('planner.exportCsv')}
            </Button>
          )}
          {exportExtra && (
            <Button variant="ghost" size="sm" className="justify-start gap-2" onClick={exportExtra.onClick} disabled={exportExtra.disabled}>
              <CopyPlus className="h-4 w-4" />
              {exportExtra.label}
            </Button>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
};

export const HeaderActionButtons = ({
  actionBarRef,
  playMode,
  canUndo,
  onUndo,
  canRedo = false,
  onRedo,
  onMenuClick,
  isSidebarCollapsed = false,
  isReadOnly = false,
  readOnlyNotice = null,
  readOnlyPulse = false,
  onAddDay,
  onOpenShare,
  isShared = false,
  onExportJson,
  onExportCsv,
  onClose,
  closeLabel,
  onOpenHistory,
  isHistoryOpen = false,
  showLive = true,
  exportExtra,
}: HeaderActionButtonsProps) => {
  const { t } = useTranslation('common');
  const { t: tLive } = useTranslation('live');
  const { t: tHistory } = useTranslation('history');
  const { withHint, hintAttrs } = useShortcutLabels();
  const ShareIcon = isShared ? Users : Share2;
  const liveLabel = playMode.isFollowing
    ? tLive(playMode.isActive ? 'controls.hide' : 'controls.show')
    : t(playMode.isActive ? 'planner.stopLiveMode' : 'planner.startLiveMode');
  const LiveIcon = playMode.isFollowing ? (playMode.isActive ? EyeOff : Eye) : playMode.isActive ? Square : Play;

  return (
    <div ref={actionBarRef} data-shortcut-bar className={cn(
      'flex items-center justify-between gap-1 px-2 md:px-1 md:py-1 pt-3 md:pt-1 print:hidden',
      'md:bg-card/95 md:backdrop-blur-sm md:supports-[backdrop-filter]:bg-card/70 md:border md:rounded-xl md:shadow-sm md:ml-auto',
      'md:order-1 w-full md:justify-end md:order-none md:w-auto md:justify-start')}>
      {/* Mobile menu control; the desktop control remains in WorkshopHeader to preserve its layout. */}
      {onMenuClick ? (
        <Button
          variant="ghost"
          size="icon"
          onClick={onMenuClick}
          className={cn('h-8 w-8 shrink-0 ml-1 md:hidden', !isSidebarCollapsed && 'lg:hidden')}
          aria-label={t('planner.menu')}
          data-planner-menu=""
        >
          <Menu className="h-5 w-5" />
        </Button>
      ) : (
        <span className="md:hidden" />
      )}
      {/* Phones: the header-side "Tag hinzufügen" is hidden below md, and the date picker is native there. */}
      {onAddDay && (
        <Button
          variant="ghost"
          size="sm"
          onClick={onAddDay}
          className="mr-auto md:hidden"
          title={withHint(t('days.add'), 'addDay')}
          aria-label={t('days.add')}
          data-add-day=""
          {...hintAttrs('addDay')}
        >
          <CalendarPlus className="h-4 w-4" />
        </Button>
      )}
      <div className="flex items-start gap-1 md:gap-0">
        {isReadOnly && <ReadOnlyBadge notice={readOnlyNotice} pulse={readOnlyPulse} />}
        {canUndo && !isReadOnly && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onUndo}
            title={withHint(t('planner.undo'), 'undo')}
            aria-label={t('planner.undo')}
            {...hintAttrs('undo')}
          >
            <Undo2 className="h-4 w-4" />
          </Button>
        )}
        {canRedo && onRedo && !isReadOnly && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onRedo}
            title={withHint(t('planner.redo'), 'redo')}
            aria-label={t('planner.redo')}
            {...hintAttrs('redo')}
          >
            <Redo2 className="h-4 w-4" />
          </Button>
        )}
        {showLive && (
          <Button
            variant={playMode.isActive ? 'default' : 'ghost'}
            size="sm"
            onClick={() => {
              if (playMode.isActive) {
                playMode.deactivate();
              } else {
                playMode.activate();
              }
            }}
            className="gap-2"
            title={withHint(liveLabel, 'togglePlayMode')}
            aria-label={liveLabel}
            aria-pressed={playMode.isActive}
            data-play-mode-trigger
            {...hintAttrs('togglePlayMode')}
          >
            <LiveIcon className="h-4 w-4" />
          </Button>
        )}

        {onOpenHistory && !isReadOnly && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onOpenHistory}
            className="hidden md:inline-flex print:hidden"
            title={withHint(tHistory('open'), 'openHistory')}
            aria-label={tHistory('open')}
            aria-haspopup="dialog"
            aria-expanded={isHistoryOpen}
            data-history-trigger
            {...hintAttrs('openHistory')}
          >
            <History className="h-4 w-4" />
          </Button>
        )}

        {onOpenShare ? (
          <Button
            variant="ghost"
            size="sm"
            className="gap-2 print:hidden"
            onClick={onOpenShare}
            title={withHint(t(isShared ? 'planner.shareShared' : 'planner.share'), 'openShare')}
            aria-label={t(isShared ? 'planner.shareShared' : 'planner.share')}
            aria-haspopup="dialog"
            data-share-trigger
            {...hintAttrs('openShare')}
          >
            <ShareIcon className="h-4 w-4" />
          </Button>
        ) : (
          <ExportMenu onExportJson={onExportJson} onExportCsv={onExportCsv} exportExtra={exportExtra} />
        )}
        {onClose && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            title={withHint(closeLabel ?? t('planner.reset'), 'closeSession')}
            aria-label={closeLabel ?? t('planner.reset')}
            data-reset-trigger
            {...hintAttrs('closeSession')}
          >
            <X className="h-4 w-4" />
          </Button>
        )}
      </div>
    </div>
  );
};
