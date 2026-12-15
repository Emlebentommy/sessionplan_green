/**
 * LiveTabTitle — The countdown in the browser tab while Live Mode runs ("04:12 · Title").
 *
 * Renders nothing; ticks on its own every second so the planner does not
 * re-render, and gives the tab its normal title back when Live Mode ends.
 * Used by: WorkshopPlanner
 */
import { useEffect, useSyncExternalStore } from 'react';
import type { PlayModeState } from '@/hooks/useLiveDay';
import { useNow } from '@/hooks/useNow';
import { countdownOf, formatCountdown } from '@/lib/liveFormat';
import { formatTitle, getAppName, subscribeAppName } from '@/lib/metaConfig';

interface LiveTabTitleProps {
  playMode: PlayModeState;
  /** The planner's own title (without the app name). */
  title: string;
}

export const LiveTabTitle = ({ playMode, title }: LiveTabTitleProps) => {
  const appName = useSyncExternalStore(subscribeAppName, getAppName, getAppName);
  const { schedule, skewMs } = playMode;
  const now = useNow(1_000, !!schedule && !schedule.paused) + skewMs;
  const countdown = schedule ? countdownOf(schedule, now) : null;
  const prefix = !countdown || countdown.state === 'ended'
    ? null
    : `${countdown.state === 'overrun' ? '+' : ''}${formatCountdown(countdown.ms, countdown.state !== 'overrun')}`;

  useEffect(() => {
    const base = formatTitle(title);
    document.title = prefix ? `${prefix} · ${base}` : base;
  }, [prefix, title, appName]);

  useEffect(() => () => {
    document.title = formatTitle(title);
  }, [title]);

  return null;
};
