import { useTranslation } from 'react-i18next';
import { useLocale } from '@/contexts/LocaleContext';
import { useNow } from '@/hooks/useNow';
import { formatClockTime, minutesLeft } from '@/lib/liveFormat';
import { cn } from '@/lib/utils';
import { usePlannerLive } from '@/modules/planner/plannerLive';
import { LiveJumpButton } from './LiveJumpButton';

interface LiveCardStatusProps {
  itemId: string;
  /** Item title, for the jump button's accessible name. */
  title?: string;
  isGroup?: boolean;
  /**
   * `column`: stacked in a card's narrow time column (sm+ / xl+);
   * `inline`: in the time row above the title (phones, narrow rooms).
   */
  variant: 'column' | 'inline';
  className?: string;
}

/** "Now · 4 min left" on the running step; ticks on its own, so the card does not re-render. */
const NowBadge = ({ endMs, held, paused, skewMs, compact }: { endMs: number; held: boolean; paused: boolean; skewMs: number; compact: boolean }) => {
  const { t } = useTranslation('live');
  const now = useNow(5_000, !paused) + skewMs;
  const left = endMs - now;
  const detail = paused
    ? null
    : held && left < 0
      ? t('card.overrun', { count: minutesLeft(-left) })
      : t('card.remaining', { count: minutesLeft(left) });
  return (
    <span
      data-live-now
      className={cn(
        'inline-flex items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold leading-tight text-primary-foreground tabular-nums',
        compact && 'flex-col gap-0 rounded-md px-1.5 text-center',
        held && left < 0 && 'bg-destructive text-destructive-foreground',
      )}
    >
      <span>{t('card.now')}</span>
      {detail && <span className={cn('font-medium', compact && 'text-[10px]')}>{compact ? detail : `· ${detail}`}</span>}
    </span>
  );
};

/**
 * Live Mode on a card: "Now" with the time left on the running step, the
 * projected start of a later item when it deviates from the plan, a step's
 * extension, and the button to continue here. Nothing while Live Mode is off.
 */
export const LiveCardStatus = ({ itemId, title, isGroup = false, variant, className }: LiveCardStatusProps) => {
  const { t } = useTranslation('live');
  const { dateLocale } = useLocale();
  const live = usePlannerLive();
  const info = live.active ? live.items.get(itemId) : undefined;
  if (!info) return null;

  const isCurrentStep = live.current?.id === itemId;
  const compact = variant === 'column';
  const projected = info.projectedStartMs !== null ? formatClockTime(info.projectedStartMs, dateLocale) : null;
  const extension = info.extendedMin;

  return (
    <span
      data-live-card-status={itemId}
      className={cn(
        'flex items-center gap-1 text-[11px] leading-tight print:hidden',
        compact ? 'flex-col items-end mt-1' : 'flex-wrap',
        className,
      )}
    >
      {isCurrentStep && live.current && (
        <NowBadge endMs={live.current.endMs} held={live.current.held} paused={live.current.paused} skewMs={live.skewMs} compact={compact} />
      )}
      {!isCurrentStep && projected && (
        <span className="font-medium text-primary-text tabular-nums" title={t('card.projectedLong', { time: projected })}>
          {t('card.projected', { time: projected })}
        </span>
      )}
      {extension !== 0 && (
        <span
          className={cn(
            'rounded border px-1 font-medium tabular-nums',
            // Solid: warning text on a warning tint reached only 4.3:1.
            extension > 0 ? 'border-warning/60 bg-card text-warning-text' : 'border-transparent bg-muted text-muted-foreground',
          )}
          title={t(extension > 0 ? 'card.extendedLong' : 'card.shortenedLong', { count: Math.abs(extension) })}
        >
          {t(extension > 0 ? 'card.extended' : 'card.shortened', { count: Math.abs(extension) })}
        </span>
      )}
      {live.canControl && !isCurrentStep && (
        <LiveJumpButton title={title} isGroup={isGroup} onJump={() => live.jumpTo(itemId)} />
      )}
    </span>
  );
};
