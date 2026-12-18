import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import type { PeopleDrop } from '@/lib/peopleDrop';
import { peopleDropChipText, safePeopleT } from '@/modules/planner/peopleDropText';
import { usePlanTeams } from '@/modules/planner/planTeams';
import type { Person } from '@/types/workshop';

interface PeopleDropChipProps {
  /** What dropping the hovering person or team would do (null: nothing hovers). */
  drop: PeopleDrop | null;
  persons: readonly Person[];
  className?: string;
}

/**
 * The note on a card while a person or team hovers it: „+ Anna Berg“,
 * „+ Technik (2)“ (adds) or „Schon eingetragen“ (nothing to add). Bottom
 * right inside the card, away from its menu and the „+“ button. Decorative:
 * the screen reader hears the drag's announcements and the result toast.
 */
export const PeopleDropChip = ({ drop, persons, className }: PeopleDropChipProps) => {
  const { t } = useTranslation('common');
  const teams = usePlanTeams();
  const text = peopleDropChipText(drop, { persons, teams }, safePeopleT(t));
  if (!text) return null;
  return (
    <span
      aria-hidden="true"
      data-people-drop-chip={drop?.kind === 'assign' ? 'add' : 'already'}
      className={cn(
        'pointer-events-none absolute bottom-1.5 right-2 z-10 max-w-[calc(100%-1rem)] truncate rounded-full px-2 py-0.5 text-xs font-medium shadow print:hidden',
        drop?.kind === 'assign' ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
        className,
      )}
    >
      {text}
    </span>
  );
};
