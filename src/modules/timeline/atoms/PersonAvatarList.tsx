import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { Person } from '@/types/workshop';
import { PersonAvatar } from '@/components/atoms/PersonAvatar';
import { personDisplay, segmentAssignedPersons } from '@/lib/people';
import { usePlanMembers } from '@/modules/planner/planMembers';
import { usePlanTeams } from '@/modules/planner/planTeams';
import { TeamPill } from './TeamPill';

interface PersonAvatarListProps {
  personIds: string[];
  persons: Person[];
  className?: string;
  /** Whole teams show only their name (read-only rooms, which have no card header to measure). */
  compact?: boolean;
}

/**
 * The persons assigned to an item, in assignment order: a whole team (all
 * members of a team with at least two) as one team bubble ({@link TeamPill}),
 * everyone else as an avatar circle (initials, or the picture of the linked
 * account while it has access; greyed out when the account has no access any
 * more). The tooltip names the person and its team.
 * Used in BlockCard, GroupCard, BreakoutCard and read-only breakout rooms.
 */
export const PersonAvatarList = ({ personIds, persons, className, compact = false }: PersonAvatarListProps) => {
  const { t } = useTranslation('common');
  const teams = usePlanTeams();
  const members = usePlanMembers();
  const segments = useMemo(() => segmentAssignedPersons(personIds ?? [], persons, teams), [personIds, persons, teams]);
  if (segments.length === 0) return null;

  return (
    <div className={cn('person-avatar-list flex items-center gap-1', compact && 'is-compact', className)}>
      {segments.map((segment) => {
        if (segment.kind === 'team') {
          return <TeamPill key={`team:${segment.team.id}`} team={segment.team} members={segment.members} />;
        }
        const { person } = segment;
        const shown = personDisplay(person, teams, members.byId, t, members.loaded);
        return (
          <PersonAvatar
            key={person.id}
            name={person.name}
            color={person.color}
            imageUrl={shown.imageUrl}
            size="sm"
            title={shown.title}
            inactiveLabel={shown.inactive ? t('people.inactive') : null}
          />
        );
      })}
    </div>
  );
};
