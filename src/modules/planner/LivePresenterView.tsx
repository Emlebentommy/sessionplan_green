/**
 * LivePresenterView — Live Mode full screen, for projector, stage and facilitation.
 *
 * A full-window dialog (Esc closes the view, not the session) with the
 * running item, a huge countdown, the clock, what comes next, the delay and
 * the projected end. The "Facilitation" variant adds the item's notes,
 * own fields (e.g. „Material“) and people, and the controls for those who may run
 * Live Mode. While it is open the screen stays awake (Wake Lock, where the
 * browser offers it); full screen is one button away. The keys of Live Mode
 * work inside it (→ / PageDown, ← / PageUp, + / −, E, P, F closes).
 * `/p/:token?present=1` opens it directly, e.g. for a projector.
 * Used by: WorkshopPlanner
 */
import { Fragment, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Maximize, Minimize, Pause, Play, SkipBack, SkipForward } from 'lucide-react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Button } from '@/components/primitives/button';
import { ToggleGroup, ToggleGroupItem } from '@/components/primitives/toggle-group';
import { useLocale } from '@/contexts/LocaleContext';
import { useNow } from '@/hooks/useNow';
import type { PlayModeState } from '@/hooks/useLiveDay';
import { delayMinutes, formatClockTime } from '@/lib/liveFormat';
import { canAdvance, canShortenBy, describeStep, MINUTE_MS } from '@/lib/liveSchedule';
import { findItemById } from '@/lib/workshopUtils';
import { getFileValues, getLinkValues, getTextValue, linkText } from '@/lib/plan-fields';
import { parseFormatting } from '@/lib/textFormatting';
import { usePlanFields } from '@/modules/planner/planFields';
import { usePlanTeams } from '@/modules/planner/planTeams';
import { usePlanMembers } from '@/modules/planner/planMembers';
import { segmentAssignedPersons } from '@/lib/people';
import { isInactivePerson } from '@/lib/personAccounts';
import { InactivePersonBadge } from '@/components/atoms/InactivePersonBadge';
import { cn } from '@/lib/utils';
import type { Person, WorkshopItem } from '@/types/workshop';
import { LiveCountdown } from './LiveCountdown';

type PresenterVariant = 'audience' | 'moderation';

interface LivePresenterViewProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  playMode: PlayModeState;
  /** Items of the live day (facilitation: notes, fields, people). */
  items: WorkshopItem[];
  persons: Person[];
  sessionTitle: string;
}

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

/** Keeps the screen on while `active` (and again after the tab was hidden). */
const useWakeLock = (active: boolean) => {
  useEffect(() => {
    const wakeLock = (navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinelLike> } }).wakeLock;
    if (!active || !wakeLock) return;
    let sentinel: WakeLockSentinelLike | null = null;
    let cancelled = false;
    const request = () => {
      wakeLock.request('screen').then((lock) => {
        if (cancelled) void lock.release();
        else sentinel = lock;
      }).catch(() => {
        // Denied (battery saver, hidden tab): the view works without it.
      });
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') request();
    };
    request();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVisible);
      void sentinel?.release().catch(() => {});
    };
  }, [active]);
};

const ClockNow = ({ locale }: { locale: string }) => {
  const now = useNow(1_000);
  return <span className="tabular-nums">{new Date(now).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}</span>;
};

export const LivePresenterView = ({ open, onOpenChange, playMode, items, persons, sessionTitle }: LivePresenterViewProps) => {
  const { t } = useTranslation('live');
  const { t: tCommon } = useTranslation('common');
  const teams = usePlanTeams();
  const members = usePlanMembers();
  const { dateLocale } = useLocale();
  const { fields } = usePlanFields();
  const [variant, setVariant] = useState<PresenterVariant>('audience');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const contentRef = useRef<HTMLDivElement | null>(null);
  useWakeLock(open);

  useEffect(() => {
    const update = () => setIsFullscreen(document.fullscreenElement !== null && document.fullscreenElement !== undefined);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);

  // Leaving the view leaves full screen too.
  useEffect(() => {
    if (!open && document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
  }, [open]);

  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen?.().catch(() => {});
    else void contentRef.current?.requestFullscreen?.().catch(() => {});
  };

  const { schedule, current, upcoming, canControl } = playMode;
  const untitled = t('untitled');
  const title = current
    ? describeStep(current.step, untitled, schedule ? (schedule.effectiveNow - current.startMs) / MINUTE_MS : 0)
    : upcoming ? describeStep(upcoming.step, untitled) : null;
  const next = current ? upcoming : null;
  const delay = schedule ? delayMinutes(schedule.delayMs) : 0;
  const item = current ? findItemById(items, current.step.id) : null;
  // As on the cards: a whole team (at least two members) as "Technik (Anna, Ben)", everyone else by name.
  // A person whose account has no access any more is greyed out and marked „Inaktiv“ (wave 6).
  const personSegments = item ? segmentAssignedPersons(item.personIds ?? [], persons, teams) : [];
  const personsText: ReactNode[] = personSegments.map((segment, index) => {
    const separator = index > 0 ? ', ' : '';
    if (segment.kind === 'team') {
      const names = segment.members.map((member) => member.name).join(', ');
      return <Fragment key={`team-${segment.team.id}`}>{separator}{tCommon('people.teamWithMembers', { team: segment.team.name, names })}</Fragment>;
    }
    if (!isInactivePerson(segment.person, members)) return <Fragment key={segment.person.id}>{separator}{segment.person.name}</Fragment>;
    return (
      <Fragment key={segment.person.id}>
        {separator}
        <span className="person-name--inactive">{segment.person.name}</span>
        {' '}
        <InactivePersonBadge className="align-middle" />
      </Fragment>
    );
  });

  // The Live Mode keys, inside the dialog (the planner's own shortcuts pause while it is open).
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target.closest('input, textarea, [contenteditable="true"], [role="radio"], [role="slider"]')) return;
    const key = event.key;
    if (key === 'f' || key === 'F') {
      event.preventDefault();
      onOpenChange(false);
      return;
    }
    if (!canControl || !schedule) return;
    const actions: Record<string, () => void> = {
      ArrowRight: playMode.next,
      PageDown: playMode.next,
      ArrowLeft: playMode.previousStep,
      PageUp: playMode.previousStep,
      '+': () => playMode.extend(MINUTE_MS),
      '-': () => playMode.extend(-MINUTE_MS),
      e: () => playMode.extend(5 * MINUTE_MS),
      p: playMode.togglePause,
    };
    const action = actions[key.length === 1 ? key.toLowerCase() : key];
    if (action) {
      event.preventDefault();
      action();
    }
  };

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          ref={contentRef}
          data-live-presenter
          onKeyDown={handleKeyDown}
          className="fixed inset-0 z-50 flex flex-col overflow-y-auto bg-background text-foreground focus:outline-none"
        >
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2 sm:px-6">
            {/* Phones: a row of its own (beside the controls it shrank to nothing). */}
            <DialogPrimitive.Title className="w-full min-w-0 truncate text-sm font-semibold sm:w-auto sm:flex-1 sm:text-base">
              {sessionTitle}
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">{t('presenter.description')}</DialogPrimitive.Description>
            <span className="text-sm text-muted-foreground sm:text-base" aria-label={t('presenter.clock')}>
              <ClockNow locale={dateLocale} />
            </span>
            <ToggleGroup
              type="single"
              value={variant}
              onValueChange={(value) => value && setVariant(value as PresenterVariant)}
              aria-label={t('presenter.title')}
              className="rounded-md border p-0.5"
            >
              <ToggleGroupItem value="audience" className="h-8 px-2 text-xs">{t('presenter.audience')}</ToggleGroupItem>
              <ToggleGroupItem value="moderation" className="h-8 px-2 text-xs">{t('presenter.moderation')}</ToggleGroupItem>
            </ToggleGroup>
            <Button
              variant="ghost"
              size="icon"
              className="h-9 w-9"
              onClick={toggleFullscreen}
              aria-label={t(isFullscreen ? 'presenter.exitFullscreen' : 'presenter.fullscreen')}
              title={t(isFullscreen ? 'presenter.exitFullscreen' : 'presenter.fullscreen')}
            >
              {isFullscreen ? <Minimize className="h-4 w-4" aria-hidden /> : <Maximize className="h-4 w-4" aria-hidden />}
            </Button>
            <DialogPrimitive.Close asChild>
              <Button variant="outline" size="sm" className="h-9">{t('presenter.close')}</Button>
            </DialogPrimitive.Close>
          </div>

          {!schedule ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
              <p className="text-2xl font-semibold sm:text-4xl">{t('presenter.inactive')}</p>
              <p className="text-muted-foreground sm:text-lg">{t('presenter.inactiveHint')}</p>
            </div>
          ) : (
            <div className={cn('flex flex-1 flex-col gap-6 p-4 sm:p-8', variant === 'moderation' && 'lg:flex-row')}>
              <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-4 text-center">
                <p className="line-clamp-3 text-3xl font-bold sm:text-5xl lg:text-6xl" data-live-presenter-title>
                  {schedule.ended ? t('bar.sessionEnded') : title}
                </p>
                <LiveCountdown schedule={schedule} skewMs={playMode.skewMs} size="presenter" className="w-full" />
                {!schedule.ended && (
                  <div className="flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-base text-muted-foreground sm:text-2xl">
                    <span className={cn(delay > 0 && 'text-warning-text', delay >= 10 && 'text-destructive-text')}>
                      {delay > 0 ? t('bar.behindLong', { count: delay }) : delay < 0 ? t('bar.aheadLong', { count: -delay }) : t('bar.onTime')}
                    </span>
                    {schedule.projectedEndMs !== null && (
                      <span>{t('bar.projectedEnd', { time: formatClockTime(schedule.projectedEndMs, dateLocale) })}</span>
                    )}
                  </div>
                )}
                {current && (
                  <p className="text-lg sm:text-3xl">
                    <span className="text-muted-foreground">{t('presenter.upNextLabel')} </span>
                    {next
                      ? `${describeStep(next.step, untitled)} · ${formatClockTime(next.startMs, dateLocale)}`
                      : t('bar.endOfSession')}
                  </p>
                )}
                {variant === 'moderation' && canControl && (
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <Button variant="outline" size="lg" onClick={playMode.previousStep} aria-label={t('controls.previous')}>
                      <SkipBack className="h-5 w-5" aria-hidden />
                    </Button>
                    <Button variant="outline" size="lg" disabled={!canShortenBy(schedule, MINUTE_MS)} onClick={() => playMode.extend(-MINUTE_MS)} aria-label={t('controls.shorten1')}>−1</Button>
                    <Button variant="outline" size="lg" disabled={!current} onClick={() => playMode.extend(MINUTE_MS)} aria-label={t('controls.extend1')}>+1</Button>
                    <Button variant="outline" size="lg" disabled={!current} onClick={() => playMode.extend(5 * MINUTE_MS)} aria-label={t('controls.extend5')}>+5</Button>
                    <Button variant="outline" size="lg" disabled={!current && !schedule.paused} onClick={playMode.togglePause}
                      aria-label={t(schedule.paused ? 'controls.resume' : 'controls.pause')} aria-pressed={schedule.paused}>
                      {schedule.paused ? <Play className="h-5 w-5" aria-hidden /> : <Pause className="h-5 w-5" aria-hidden />}
                    </Button>
                    <Button size="lg" disabled={!canAdvance(schedule)} onClick={playMode.next} className="gap-2">
                      <SkipForward className="h-5 w-5" aria-hidden />
                      {t(current ? 'controls.next' : 'controls.startNow')}
                    </Button>
                  </div>
                )}
              </div>

              {variant === 'moderation' && item && (
                <aside className="flex w-full flex-col gap-4 overflow-y-auto rounded-lg border bg-card p-4 text-left lg:max-w-md">
                  {personsText.length > 0 && (
                    <section>
                      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('presenter.persons')}</h2>
                      <p>{personsText}</p>
                    </section>
                  )}
                  {item.notes?.trim() && (
                    <section>
                      <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('presenter.notes')}</h2>
                      <p className="whitespace-pre-wrap">{parseFormatting(item.notes)}</p>
                    </section>
                  )}
                  {fields.map((field) => {
                    const text = field.type === 'longtext'
                      ? getTextValue(item, field).trim()
                      : field.type === 'link'
                        ? getLinkValues(item, field).map(linkText).join(', ')
                        : getFileValues(item, field).map((file) => file.name).join(', ');
                    if (!text) return null;
                    return (
                      <section key={field.id}>
                        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{field.name}</h2>
                        <p className="whitespace-pre-wrap">{field.type === 'longtext' ? parseFormatting(text) : text}</p>
                      </section>
                    );
                  })}
                </aside>
              )}
            </div>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};
