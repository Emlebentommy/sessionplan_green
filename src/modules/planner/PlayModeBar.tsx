/**
 * PlayModeBar — The Live Mode bar under the planner header.
 *
 * Shows the time left of the running step large and to the second, what runs
 * now and next (with its projected start), how far the run is behind or ahead
 * of the plan and when it will end. People who may control the run get
 * −1 / +1 / +5 minutes, pause, "Weiter", the jump list and a menu with
 * "Zurück", undo and auto-advance; followers of a shared run see who runs it.
 * Everyone can open the presenter view, follow the current position and
 * switch the sounds. Below md the controls shrink to large icon buttons.
 * Used by: WorkshopPlanner (lazy-loaded while Live Mode runs)
 */
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bell,
  BellOff,
  ChevronRight,
  EyeOff,
  ListOrdered,
  LocateFixed,
  MoreHorizontal,
  Pause,
  Play,
  Radio,
  SkipForward,
  Square,
} from 'lucide-react';
import { Button } from '@/components/primitives/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import { useLocale } from '@/contexts/LocaleContext';
import { useShortcutLabels } from '@/hooks/useShortcutLabels';
import type { PlayModeState } from '@/hooks/useLiveDay';
import { delayMinutes, formatClockTime } from '@/lib/liveFormat';
import { canAdvance, canShortenBy, describeStep, MINUTE_MS } from '@/lib/liveSchedule';
import { cn } from '@/lib/utils';
import { LiveCountdown } from './LiveCountdown';
import { LiveJumpMenu } from './LiveJumpMenu';

export interface PlayModeBarProps {
  playMode: PlayModeState;
  /** Day of a multi-day plan that is running; null for single-day plans. */
  dayLabel?: string | null;
  soundsEnabled: boolean;
  onToggleSounds: () => void;
  /** Scroll along with the running step. */
  follow: boolean;
  onFollowChange: (follow: boolean) => void;
  onBackToCurrent: () => void;
  onOpenPresenter: () => void;
  jumpMenuOpen: boolean;
  onJumpMenuOpenChange: (open: boolean) => void;
}

const MINUS = '−';

export const PlayModeBar = ({
  playMode,
  dayLabel = null,
  soundsEnabled,
  onToggleSounds,
  follow,
  onFollowChange,
  onBackToCurrent,
  onOpenPresenter,
  jumpMenuOpen,
  onJumpMenuOpenChange,
}: PlayModeBarProps) => {
  const { t } = useTranslation('live');
  const { dateLocale } = useLocale();
  const { withHint, hintAttrs } = useShortcutLabels();
  const { schedule, current, upcoming, canControl, isFollowing, controlledBy, isShared, syncState } = playMode;
  const untitled = t('untitled');

  const [isSoundPulsing, setIsSoundPulsing] = useState(false);
  useEffect(() => {
    if (playMode.soundPulse === 0) return;
    setIsSoundPulsing(true);
    const timeout = window.setTimeout(() => setIsSoundPulsing(false), 300);
    return () => window.clearTimeout(timeout);
  }, [playMode.soundPulse]);

  // Spoken once per change: the new step, and the last minute of a step.
  const [announcement, setAnnouncement] = useState('');
  const currentLabel = current ? describeStep(current.step, untitled, (schedule!.effectiveNow - current.startMs) / MINUTE_MS) : null;
  const oneMinuteLeft = !!current && current.overrunMs === 0
    && current.endMs - schedule!.effectiveNow <= MINUTE_MS && current.endMs - current.startMs > 2 * MINUTE_MS;
  const announced = useRef<{ step: string | null; minute: boolean }>({ step: null, minute: false });
  const currentId = current?.step.id ?? null;
  useEffect(() => {
    if (currentId !== announced.current.step) {
      announced.current = { step: currentId, minute: false };
      if (currentLabel) setAnnouncement(t('countdown.stepStarted', { title: currentLabel }));
    } else if (oneMinuteLeft && !announced.current.minute) {
      announced.current.minute = true;
      setAnnouncement(t('countdown.oneMinuteLeft'));
    }
  }, [currentId, currentLabel, oneMinuteLeft, t]);

  if (!schedule) return null;

  const waiting = !current && !!upcoming;
  const ended = schedule.ended;
  const title = current ? currentLabel : upcoming ? describeStep(upcoming.step, untitled) : null;
  const nextEntry = current ? upcoming : null;
  const delay = delayMinutes(schedule.delayMs);
  const paused = schedule.paused;
  const canExtend = canControl && !!current;
  const canShorten = canExtend && canShortenBy(schedule, MINUTE_MS);
  const canGoOn = canAdvance(schedule);

  // A stop, not "close this bar": for a shared run it ends Live Mode for everyone (undo via toast).
  const stopLabel = t(isFollowing ? 'controls.hide' : isShared ? 'controls.stopShared' : 'controls.stop');

  const delayLong = delay === 0 ? t('bar.onTime') : t(delay > 0 ? 'bar.behindLong' : 'bar.aheadLong', { count: Math.abs(delay) });

  const statusText = isFollowing
    ? controlledBy ? t('bar.controlledBy', { name: controlledBy.name }) : t('bar.live')
    : t('bar.live');
  const statusHint = isFollowing || isShared ? t('bar.sharedHint') : t('bar.localHint');

  const iconButton = 'h-10 w-10 md:h-8 md:w-8';
  const extendButton = 'h-10 min-w-10 px-2 md:h-8 md:min-w-8 text-xs font-semibold tabular-nums';

  return (
    <section
      aria-label={t('bar.region')}
      data-live-bar
      className="sm:m-4 sm:mt-3 bg-[color-mix(in_srgb,color-mix(in_srgb,hsl(var(--primary))_10%,hsl(var(--background))_90%)_95%,transparent)] backdrop-blur supports-[backdrop-filter]:bg-[color-mix(in_srgb,color-mix(in_srgb,hsl(var(--primary))_30%,hsl(var(--background))_70%)_30%,transparent)] sm:border sm:rounded-lg print:hidden"
    >
      <span className="sr-only" aria-live="polite">{announcement}</span>
      {/* Followers have only two icons: they stay in the first row instead of taking a row of their own on phones. */}
      <div
        className={cn(
          'mx-auto flex gap-2 px-4 py-2 sm:px-6 md:items-center md:gap-4 lg:px-8',
          canControl ? 'flex-col md:flex-row' : 'flex-row items-center',
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-3 md:gap-4">
          <LiveCountdown schedule={schedule} skewMs={playMode.skewMs} className="w-24 shrink-0 md:w-32" />

          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <span className="inline-flex items-center gap-1 font-semibold text-primary-text" title={statusHint}>
                <Radio className="h-3 w-3 motion-safe:animate-pulse" aria-hidden />
                {statusText}
              </span>
              {dayLabel && (
                <span className="rounded-full bg-primary/10 px-2 py-0.5 font-medium text-primary-text">{dayLabel}</span>
              )}
              {!ended && (
                <span
                  data-live-delay={delay}
                  title={delayLong}
                  className={cn(
                    'rounded-full border px-2 py-0.5 font-medium tabular-nums',
                    // A solid chip: warning text on a tint over the translucent bar fell below 4.5:1.
                    delay > 0 ? 'border-warning/60 bg-card text-warning-text' : 'border-transparent bg-muted text-muted-foreground',
                    delay >= 10 && 'border-destructive/50 text-destructive-text',
                  )}
                >
                  <span aria-hidden="true">
                    {delay > 0 ? t('bar.behind', { count: delay }) : delay < 0 ? t('bar.ahead', { count: -delay }) : t('bar.onTime')}
                  </span>
                  <span className="sr-only">{delayLong}</span>
                </span>
              )}
              {!ended && schedule.projectedEndMs !== null && (
                <span className="hidden text-muted-foreground sm:inline">
                  {t('bar.projectedEnd', { time: formatClockTime(schedule.projectedEndMs, dateLocale) })}
                </span>
              )}
              {syncState === 'failed' && (
                <span role="status" className="font-medium text-destructive-text">{t('bar.notSynced')}</span>
              )}
            </div>
            <p className="line-clamp-2 text-sm font-semibold sm:text-base" data-live-title>
              {ended ? t('bar.sessionEnded') : waiting ? t('bar.waitingFor', { title }) : title}
            </p>
            {current && (
              <p className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground" data-live-next>
                <ChevronRight className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="shrink-0">{t('bar.upNextLabel')}</span>
                <span className="truncate text-foreground">
                  {nextEntry ? describeStep(nextEntry.step, untitled) : t('bar.endOfSession')}
                </span>
                {nextEntry && (
                  <span className="shrink-0 tabular-nums">· {t('bar.upNextAt', { time: formatClockTime(nextEntry.startMs, dateLocale) })}</span>
                )}
              </p>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
          {canControl && (
            <>
              <Button
                variant="outline"
                size="sm"
                className={cn(extendButton, 'hidden md:inline-flex')}
                disabled={!canShorten}
                onClick={() => playMode.extend(-MINUTE_MS)}
                aria-label={t('controls.shorten1')}
                title={withHint(t('controls.shorten1'), 'liveShorten1')}
                {...hintAttrs('liveShorten1')}
              >
                {MINUS}1
              </Button>
              <Button
                variant="outline"
                size="sm"
                className={extendButton}
                disabled={!canExtend}
                onClick={() => playMode.extend(MINUTE_MS)}
                aria-label={t('controls.extend1')}
                title={withHint(t('controls.extend1'), 'liveExtend1')}
                {...hintAttrs('liveExtend1')}
              >
                +1
              </Button>
              <Button
                variant="outline"
                size="sm"
                className={extendButton}
                disabled={!canExtend}
                onClick={() => playMode.extend(5 * MINUTE_MS)}
                aria-label={t('controls.extend5')}
                title={withHint(t('controls.extend5'), 'liveExtend5')}
                {...hintAttrs('liveExtend5')}
              >
                +5
              </Button>
              <Button
                variant="ghost"
                size="icon"
                className={iconButton}
                disabled={!current && !paused}
                onClick={playMode.togglePause}
                aria-label={t(paused ? 'controls.resume' : 'controls.pause')}
                title={withHint(t(paused ? 'controls.resume' : 'controls.pause'), 'livePause')}
                aria-pressed={paused}
                {...hintAttrs('livePause')}
              >
                {paused ? <Play className="h-4 w-4" aria-hidden /> : <Pause className="h-4 w-4" aria-hidden />}
              </Button>
              <Button
                size="sm"
                className="h-10 gap-1.5 px-3 md:h-8"
                disabled={!canGoOn}
                onClick={playMode.next}
                aria-label={t(waiting ? 'controls.startNow' : 'controls.next')}
                title={withHint(t(waiting ? 'controls.startNow' : 'controls.next'), 'liveNext')}
                {...hintAttrs('liveNext')}
              >
                <SkipForward className="h-4 w-4" aria-hidden />
                <span>{t(waiting ? 'controls.startNow' : 'controls.next')}</span>
              </Button>
              <LiveJumpMenu
                schedule={schedule}
                open={jumpMenuOpen}
                onOpenChange={onJumpMenuOpenChange}
                onJump={(stepId) => playMode.jumpTo(stepId)}
              >
                <Button
                  variant="ghost"
                  size="icon"
                  className={iconButton}
                  aria-label={t('controls.jumpTo')}
                  title={withHint(t('controls.jumpTo'), 'liveJump')}
                  {...hintAttrs('liveJump')}
                >
                  <ListOrdered className="h-4 w-4" aria-hidden />
                </Button>
              </LiveJumpMenu>
            </>
          )}
          {!follow && (
            <Button
              variant="ghost"
              size="icon"
              className={cn(iconButton, 'hidden sm:inline-flex')}
              onClick={onBackToCurrent}
              aria-label={t('controls.backToCurrent')}
              title={t('controls.backToCurrent')}
            >
              <LocateFixed className="h-4 w-4" aria-hidden />
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className={cn(iconButton, isSoundPulsing && 'bg-primary/20 text-primary-text')}
                aria-label={t('controls.more')}
                title={t('controls.more')}
              >
                <MoreHorizontal className="h-4 w-4" aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
              {canControl && (
                <>
                  <DropdownMenuItem disabled={!playMode.previous && !current} onSelect={playMode.previousStep}>
                    {t('controls.previous')}
                  </DropdownMenuItem>
                  <DropdownMenuItem className="md:hidden" disabled={!canShorten} onSelect={() => playMode.extend(-MINUTE_MS)}>
                    {t('controls.shorten1')}
                  </DropdownMenuItem>
                  {playMode.canUndo && <DropdownMenuItem onSelect={playMode.undo}>{t('controls.undo')}</DropdownMenuItem>}
                  <DropdownMenuCheckboxItem
                    checked={!!playMode.run?.autoAdvance}
                    onCheckedChange={(checked) => playMode.setAutoAdvance(checked === true)}
                  >
                    {t('controls.autoAdvance')}
                  </DropdownMenuCheckboxItem>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuItem onSelect={onOpenPresenter}>{t('controls.presenter')}</DropdownMenuItem>
              <DropdownMenuCheckboxItem checked={follow} onCheckedChange={(checked) => onFollowChange(checked === true)}>
                {t('controls.follow')}
              </DropdownMenuCheckboxItem>
              <DropdownMenuItem onSelect={onBackToCurrent}>{t('controls.backToCurrent')}</DropdownMenuItem>
              <DropdownMenuCheckboxItem checked={soundsEnabled} onCheckedChange={onToggleSounds}>
                <span className="flex items-center gap-2">
                  {soundsEnabled ? <Bell className="h-3.5 w-3.5" aria-hidden /> : <BellOff className="h-3.5 w-3.5" aria-hidden />}
                  {t('controls.sounds')}
                </span>
              </DropdownMenuCheckboxItem>
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="ghost"
            size="icon"
            className={iconButton}
            onClick={playMode.deactivate}
            aria-label={stopLabel}
            title={stopLabel}
          >
            {isFollowing ? <EyeOff className="h-4 w-4" aria-hidden /> : <Square className="h-3.5 w-3.5 fill-current" aria-hidden />}
          </Button>
        </div>
      </div>
    </section>
  );
};
