/**
 * plannerLive — Live Mode as the timeline's cards see it.
 *
 * WorkshopPlanner provides it while Live Mode runs on the day shown: each
 * card reads its own state (play state, projected start, extension) and
 * offers "continue here" without props threaded through every container.
 * The value only changes when something on the cards changes, not with every
 * clock tick. Defaults to inactive, so cards work on their own (tests).
 */
import { createContext, useContext } from 'react';
import type { LiveItemInfo } from '@/hooks/usePlayMode';

export interface PlannerLive {
  /** Live Mode runs on the day shown. */
  active: boolean;
  /** This person may move the run (jump buttons). */
  canControl: boolean;
  items: ReadonlyMap<string, LiveItemInfo>;
  /** The step running now: its card shows "Jetzt" and the time left. */
  current: { id: string; endMs: number; held: boolean; paused: boolean } | null;
  /** Server clock minus local clock: `Date.now() + skewMs` is the run's clock. */
  skewMs: number;
  /** Continues the run at an item now; false if it cannot be jumped to. */
  jumpTo: (itemId: string) => boolean;
}

const INACTIVE: PlannerLive = {
  active: false,
  canControl: false,
  items: new Map(),
  current: null,
  skewMs: 0,
  jumpTo: () => false,
};

export const PlannerLiveContext = createContext<PlannerLive>(INACTIVE);

export const usePlannerLive = (): PlannerLive => useContext(PlannerLiveContext);
