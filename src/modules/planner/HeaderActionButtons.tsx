/**
 * HeaderActionButtons — Action button bar rendered beside the WorkshopHeader.
 *
 * Holds undo, the Live Mode toggle, sharing (the share dialog of a stored
 * session, or an export menu where there is none) and the close button. A
 * read-only plan shows a badge instead of undo; the sidebar menu button only
 * appears where there is a sidebar. Someone who follows a shared Live Mode
 * run cannot stop it: for them the toggle shows or hides it on this device.
 */
import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Braces, Download, Eye, EyeOff, FileSpreadsheet, Menu, Play, Printer, Share2, Square, Undo2, Users, X } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { Badge } from '@/components/primitives/badge';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/primitives/tooltip';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/primitives/popover';
import { useShortcutLabels } from '@/hooks/useShortcutLabels';
import { cn } from '@/lib/utils';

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
  /** Opens the sidebar on small screens; absent where there is no sidebar (read-only plan). */
  onMenuClick?: () => void;
  isSidebarCollapsed?: boolean;
  /** Shows the "read only" badge. */
  isReadOnly?: boolean;
  /** Opens the share dialog of a stored session. Without it, an export menu takes its place. */
  onOpenShare?: () => void;
  /** Shared with people or by link: the share button shows people instead of the share icon. */
  isShared?: boolean;
  /** Exports offered by the export menu (views without a share dialog). */
  onExportJson?: () => void;
  onExportCsv?: () => void;
  /** Leaves the planner for the overview; absent on pages without one. */
  onClose?: () => void;
}

/** Print, JSON and CSV for views without the share dialog (public link, snapshot). */
const ExportMenu = ({ onExportJson, onExportCsv }: Pick<HeaderActionButtonsProps, 'onExportJson' | 'onExportCsv'>) => {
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
  onMenuClick,
  isSidebarCollapsed = false,
  isReadOnly = false,
  onOpenShare,
  isShared = false,
  onExportJson,
  onExportCsv,
  onClose,
}: HeaderActionButtonsProps) => {
  const { t } = useTranslation('common');
  const { t: tLive } = useTranslation('live');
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
        >
          <Menu className="h-5 w-5" />
        </Button>
      ) : (
        <span className="md:hidden" />
      )}
      <div className="flex items-start gap-1 md:gap-0">
        {isReadOnly && (
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <span tabIndex={0} aria-label={t('planner.readOnlyChipDescription')} className="self-center shrink-0 px-1 print:hidden">
                  <Badge variant="secondary" className="whitespace-nowrap font-normal text-muted-foreground print:hidden md:-translate-y-0.5">
                    {t('planner.readOnlyChip')}
                  </Badge>
                </span>
              </TooltipTrigger>
              <TooltipContent className="max-w-64">{t('planner.readOnlyChipDescription')}</TooltipContent>
            </Tooltip>
          </TooltipProvider>
        )}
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
          <ExportMenu onExportJson={onExportJson} onExportCsv={onExportCsv} />
        )}
        {onClose && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onClose}
            title={withHint(t('planner.reset'), 'closeSession')}
            aria-label={t('planner.reset')}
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
