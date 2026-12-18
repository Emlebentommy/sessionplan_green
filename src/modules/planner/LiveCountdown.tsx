/**
 * LiveCountdown — The time left of the running step, large and to the second.
 *
 * Ticks on its own every second from the schedule's timestamps (the rest of
 * Live Mode updates every few seconds and at step boundaries). States:
 * normal, warning (shortly before the end), overrun (a held step, "+02:13"),
 * paused (also while overrunning: "Pausiert · überzogen"), waiting ("Beginnt
 * in 04:12") and ended. The digits never blink (contrast, WCAG 2.2.2): an
 * overrun shows in red, and its progress bar pulses three times. A
 * `role="timer"` with a spoken name ("6 Minuten 5 Sekunden") that is not
 * announced every second; the bar announces step changes and the last minute.
 * Used by: PlayModeBar, LivePresenterView
 */
import { Pause } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNow } from '@/hooks/useNow';
import { countdownOf, countdownParts, formatCountdown, type CountdownState } from '@/lib/liveFormat';
import type { LiveSchedule } from '@/lib/liveSchedule';
import { cn } from '@/lib/utils';

const TEXT_BY_STATE: Record<CountdownState, string> = {
  normal: 'text-primary-text',
  warning: 'text-warning-text',
  overrun: 'text-destructive-text',
  paused: 'text-muted-foreground',
  waiting: 'text-foreground',
  ended: 'text-muted-foreground',
};

const BAR_BY_STATE: Record<CountdownState, string> = {
  normal: 'bg-primary',
  warning: 'bg-warning',
  overrun: 'bg-destructive motion-safe:animate-[pulse_2s_cubic-bezier(0.4,0,0.6,1)_3]',
  paused: 'bg-muted-foreground/60',
  waiting: 'bg-muted-foreground/40',
  ended: 'bg-muted-foreground/40',
};

const CAPTION_KEY: Record<CountdownState, string> = {
  normal: 'countdown.remaining',
  warning: 'countdown.remaining',
  overrun: 'countdown.overrun',
  paused: 'countdown.paused',
  waiting: 'countdown.startsIn',
  ended: 'countdown.ended',
};

interface LiveCountdownProps {
  schedule: LiveSchedule;
  /** Server clock minus local clock. */
  skewMs: number;
  /** `bar`: in the Live bar; `presenter`: fills the presenter view. */
  size?: 'bar' | 'presenter';
  className?: string;
}

export const LiveCountdown = ({ schedule, skewMs, size = 'bar', className }: LiveCountdownProps) => {
  const { t } = useTranslation('live');
  const now = useNow(1_000, !schedule.paused && !schedule.ended) + skewMs;
  const countdown = countdownOf(schedule, now);
  const text = countdown.state === 'ended'
    ? '–'
    : `${countdown.over ? '+' : ''}${formatCountdown(countdown.ms, !countdown.over)}`;
  const caption = t(countdown.state === 'paused' && countdown.over ? 'countdown.pausedOverrun' : CAPTION_KEY[countdown.state]);
  const presenter = size === 'presenter';
  // Read as a duration, not as a clock time ("06:05" would be five past six).
  const parts = countdownParts(countdown.ms, !countdown.over);
  const spoken = countdown.state === 'ended'
    ? ''
    : [
        parts.hours > 0 ? t('countdown.spoken.hours', { count: parts.hours }) : null,
        parts.hours > 0 || parts.minutes > 0 ? t('countdown.spoken.minutes', { count: parts.minutes }) : null,
        t('countdown.spoken.seconds', { count: parts.seconds }),
      ].filter(Boolean).join(' ');

  return (
    <div data-live-countdown data-state={countdown.state} className={cn('flex min-w-0 flex-col', presenter && 'items-center', className)}>
      <span className={cn('text-[11px] font-medium uppercase tracking-wide text-muted-foreground', presenter && 'text-base sm:text-xl')}>
        {caption}
      </span>
      <span
        role="timer"
        aria-live="off"
        aria-label={spoken ? t('countdown.timerAria', { caption, time: spoken }) : caption}
        className={cn(
          'flex items-center gap-1.5 font-bold leading-none tabular-nums',
          presenter ? 'text-[min(22vw,14rem)]' : 'text-2xl md:text-3xl',
          TEXT_BY_STATE[countdown.state],
        )}
      >
        {countdown.state === 'paused' && <Pause className={presenter ? 'h-[0.6em] w-[0.6em]' : 'h-5 w-5'} aria-hidden />}
        {text}
      </span>
      <div
        className={cn('mt-1.5 w-full overflow-hidden rounded-full bg-muted', presenter ? 'h-3 max-w-3xl' : 'h-2')}
        aria-hidden
      >
        <div
          className={cn('h-full rounded-full transition-[width] duration-1000 ease-linear motion-reduce:transition-none', BAR_BY_STATE[countdown.state])}
          style={{ width: `${Math.round(countdown.progress * 1000) / 10}%` }}
        />
      </div>
    </div>
  );
};
