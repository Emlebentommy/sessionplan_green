/**
 * The `event` hint of `PUT /api/sessions/{id}/live` for the activity log
 * (docs/API.md, „Live-Zustand“): what one Live Mode action did. Start and stop
 * the server derives itself from the old and new state; undo (`replace`) and
 * several actions sent together get no hint.
 */
import type { LiveEventHint } from '@/lib/api/live';
import type { LiveAction, LiveRunState } from '@/lib/liveRun';
import { computeLiveSchedule, type LiveStep } from '@/lib/liveSchedule';

/** The server takes item ids of at most 64 characters without control characters. */
// eslint-disable-next-line no-control-regex
const isHintItemId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 64 && !/[\u0000-\u001f\u007f]/.test(id);

const MAX_EXTEND_MS = 86_400_000;

/**
 * The hint for `action`, applied at `at` (server clock) with `next` as the resulting run.
 * `steps` are the steps of the run's day (to name the block „Weiter“/„Zurück“ leads to).
 */
export function liveEventHint(
  action: LiveAction | { type: 'replace' },
  next: LiveRunState | null,
  steps: LiveStep[] | null,
  at: number,
): LiveEventHint | null {
  switch (action.type) {
    case 'jump':
      return isHintItemId(action.itemId) ? { type: 'jump', itemId: action.itemId } : { type: 'jump' };
    case 'next':
    case 'previous': {
      let itemId: string | null = null;
      if (next && steps && steps.length > 0) {
        const schedule = computeLiveSchedule(steps, next, at);
        const index = schedule.current ?? schedule.upcoming;
        itemId = index !== null ? schedule.steps[index]?.step.id ?? null : null;
      }
      return isHintItemId(itemId) ? { type: action.type, itemId } : { type: action.type };
    }
    case 'pause':
    case 'resume':
      return { type: action.type };
    case 'extend':
      return Number.isInteger(action.ms) && action.ms !== 0 && Math.abs(action.ms) <= MAX_EXTEND_MS ? { type: 'extend', ms: action.ms } : null;
    case 'setAutoAdvance':
      return { type: 'setAutoAdvance', value: action.value };
    default:
      return null;
  }
}
