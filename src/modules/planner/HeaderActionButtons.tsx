/**
 * HeaderActionButtons — Action button bar rendered beside the WorkshopHeader
 * (SIDEBAR_SPEC §3.8).
 *
 * Left to right: undo and redo (only when possible), Live, Teilen (the share
 * dialog of a stored session; with the number of people it is shared with),
 * „…“ (PlannerMoreMenu: history, output, my view, AI, shortcuts) and the
 * close button. From 1280 px Live and Teilen show text labels, below icons
 * only. A read-only plan shows the "Nur lesen" badge instead of undo; its (i)
 * opens the view's notice with its action (ReadOnlyBadge). Phones get "Tag
 * hinzufügen" for a single-day plan (larger screens have it beside the
 * header). Someone who follows a shared Live Mode run cannot stop it: for them
 * the toggle shows or hides it on this device. The preview of a saved version
 * has no Live toggle and its close button leads back to the current version.
 */
import type { Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { CalendarPlus, Eye, EyeOff, Play, Redo2, Share2, Square, Undo2, X } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { useShortcutLabels } from '@/hooks/useShortcutLabels';
import { cn } from '@/lib/utils';
import { ReadOnlyBadge } from '@/modules/planner/ReadOnlyBadge';
import type { ReadOnlyNoticeContent } from '@/modules/planner/readOnlyNotice';
import { PlannerMoreMenu, type PlannerMoreMenuProps } from '@/modules/planner/PlannerMoreMenu';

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
  /** Shows the "Nur lesen" badge. */
  isReadOnly?: boolean;
  /** What the badge's (i) explains: the view's notice and its action; null for the general text. */
  readOnlyNotice?: ReadOnlyNoticeContent | null;
  /** The badge's (i) draws attention for a moment (the notice just collapsed by itself). */
  readOnlyPulse?: boolean;
  /** Phones only (below md): adds a further day to a single-day plan. */
  onAddDay?: () => void;
  /** Opens the share dialog of a stored session. Without it, ⇧C opens „…“. */
  onOpenShare?: () => void;
  /** People the session is shared with (owners and editors see it; null: not shown). */
  shareCount?: number | null;
  /** Shared by a link only (no people): the share button says so. */
  sharedByLink?: boolean;
  /** Leaves the planner for the overview; absent on pages without one. */
  onClose?: () => void;
  /** Name of the close button (default „Session schließen“), e.g. „Zur aktuellen Fassung“ in a version preview. */
  closeLabel?: string;
  /** False: no Live Mode toggle (version preview). */
  showLive?: boolean;
  /** The „…“ menu (the same for every view; what it offers depends on the props). */
  moreMenu: PlannerMoreMenuProps;
}

export const HeaderActionButtons = ({
  actionBarRef,
  playMode,
  canUndo,
  onUndo,
  canRedo = false,
  onRedo,
  isReadOnly = false,
  readOnlyNotice = null,
  readOnlyPulse = false,
  onAddDay,
  onOpenShare,
  shareCount = null,
  sharedByLink = false,
  onClose,
  closeLabel,
  showLive = true,
  moreMenu,
}: HeaderActionButtonsProps) => {
  const { t } = useTranslation('common');
  const { t: tLive } = useTranslation('live');
  const { withHint, hintAttrs } = useShortcutLabels();
  const wide = useMediaQuery('(min-width: 1280px)');
  const liveLabel = playMode.isFollowing
    ? tLive(playMode.isActive ? 'controls.hide' : 'controls.show')
    : t(playMode.isActive ? 'planner.stopLiveMode' : 'planner.startLiveMode');
  const liveText = playMode.isFollowing
    ? liveLabel
    : t(playMode.isActive ? 'planner.liveStopLabel' : 'planner.liveLabel');
  const LiveIcon = playMode.isFollowing ? (playMode.isActive ? EyeOff : Eye) : playMode.isActive ? Square : Play;
  const peopleCount = shareCount !== null && shareCount > 0 ? shareCount : null;
  const shareName = peopleCount !== null
    ? t('planner.shareWithCount', { count: peopleCount })
    : sharedByLink ? t('planner.shareByLink') : t('planner.shareLabel');

  return (
    <div ref={actionBarRef} data-shortcut-bar className={cn(
      'flex items-center gap-1 px-2 md:px-1 md:py-1 pt-3 md:pt-1 print:hidden',
      'md:bg-card/95 md:backdrop-blur-sm md:supports-[backdrop-filter]:bg-card/70 md:border md:rounded-xl md:shadow-sm md:ml-auto',
      'w-full md:w-auto')}>
      <div className="flex items-center gap-1 md:contents">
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
        {/* Phones: the header-side "Tag hinzufügen" is hidden below md, and the date picker is native there. */}
        {onAddDay && (
          <Button
            variant="ghost"
            size="sm"
            onClick={onAddDay}
            className="md:hidden"
            title={withHint(t('days.add'), 'addDay')}
            aria-label={t('days.add')}
            data-add-day=""
            {...hintAttrs('addDay')}
          >
            <CalendarPlus className="h-4 w-4" />
          </Button>
        )}
      </div>
      <span className="flex-1 md:hidden" aria-hidden="true" />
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
          {wide && <span aria-hidden="true">{liveText}</span>}
        </Button>
      )}

      {onOpenShare && (
        <Button
          variant="ghost"
          size="sm"
          className="relative gap-2 print:hidden"
          onClick={onOpenShare}
          title={withHint(shareName, 'openShare')}
          aria-label={shareName}
          aria-haspopup="dialog"
          data-share-trigger
          {...hintAttrs('openShare')}
        >
          <Share2 className="h-4 w-4" />
          {wide && <span aria-hidden="true">{t('planner.shareLabel')}</span>}
          {peopleCount !== null && (wide ? (
            <span aria-hidden="true" className="rounded-full bg-muted px-1.5 text-xs font-medium tabular-nums text-muted-foreground" data-share-count={peopleCount}>
              {peopleCount}
            </span>
          ) : (
            <span aria-hidden="true" className="absolute right-0.5 top-0.5 min-w-4 rounded-full bg-primary px-1 text-[10px] font-semibold leading-4 text-primary-foreground tabular-nums" data-share-count={peopleCount}>
              {peopleCount}
            </span>
          ))}
        </Button>
      )}
      <PlannerMoreMenu {...moreMenu} shareTrigger={!onOpenShare} />
      {onClose && (
        <Button
          variant="ghost"
          size="sm"
          onClick={onClose}
          title={closeLabel ?? t('planner.reset')}
          aria-label={closeLabel ?? t('planner.reset')}
          data-reset-trigger
        >
          <X className="h-4 w-4" />
        </Button>
      )}
    </div>
  );
};
