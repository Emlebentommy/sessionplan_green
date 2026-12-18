/**
 * useCardPersonAssign — whether a block, group or breakout card offers the "+"
 * that assigns persons (AssignPersonsButton in ItemHeader's `assign` slot).
 */
import { useIsMobile } from '@/hooks/use-mobile';
import { usePlanPeopleActions } from '@/modules/planner/planPeople';
import { usePlannerLive } from '@/modules/planner/plannerLive';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';

/**
 * Whether a card offers its "+": `off` = not rendered and no space taken
 * (read-only, phones below 768 px where the details drawer is the way, no
 * assignment actions); `held` = Live Mode runs on the day shown: kept in
 * place but invisible, so cards do not move when it starts or stops;
 * `shown` = there, revealed on hover or focus (always on touch screens).
 */
export type CardPersonAssign = 'off' | 'shown' | 'held';

export const useCardPersonAssign = (): CardPersonAssign => {
  const readOnly = usePlannerReadOnly();
  const isMobile = useIsMobile();
  const live = usePlannerLive();
  const { assignPersons } = usePlanPeopleActions();
  if (readOnly || isMobile || !assignPersons) return 'off';
  return live.active ? 'held' : 'shown';
};
