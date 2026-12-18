import { Fragment, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Person, Team } from '@/types/workshop';
import { PersonAvatar } from '@/components/atoms/PersonAvatar';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { groupPersonsByTeam, personDisplay } from '@/lib/people';
import { usePlanMembers } from '@/modules/planner/planMembers';
import { cn } from '@/lib/utils';

interface LanePersonPickerProps {
  persons: Person[];
  selectedIds: string[];
  onToggle: (personId: string) => void;
  /** The plan's teams: persons are ordered by team, with a thin divider between teams. */
  teams?: Team[];
}

/**
 * Person toggles in a breakout lane header. On touch devices the avatars stay
 * at their normal size until the user taps them; only then do they grow to
 * touch-target size so a selection can be made. A tap anywhere else shrinks
 * them again. Mouse users toggle directly. With teams, the persons come team
 * by team and their tooltip names the team.
 */
export const LanePersonPicker = ({ persons, selectedIds, onToggle, teams = [] }: LanePersonPickerProps) => {
  const { t } = useTranslation('common');
  const members = usePlanMembers();
  const isCoarse = useMediaQuery('(pointer: coarse)');
  const [expanded, setExpanded] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const isActive = !isCoarse || expanded;

  useEffect(() => {
    if (!expanded) return;
    const collapseOnOutside = (e: PointerEvent) => {
      if (!containerRef.current?.contains(e.target as Node)) setExpanded(false);
    };
    document.addEventListener('pointerdown', collapseOnOutside, true);
    return () => document.removeEventListener('pointerdown', collapseOnOutside, true);
  }, [expanded]);

  useEffect(() => {
    if (!isCoarse) setExpanded(false);
  }, [isCoarse]);

  return (
    <div
      ref={containerRef}
      className={cn('lane-person-picker flex flex-wrap gap-1', isActive && 'is-expanded')}
      onClickCapture={(e) => {
        if (isActive) return;
        // First tap only enlarges the avatars; it must not toggle a person.
        e.preventDefault();
        e.stopPropagation();
        setExpanded(true);
      }}
    >
      {groupPersonsByTeam(persons, teams).map((group, groupIndex) => (
        <Fragment key={group.team?.id ?? 'none'}>
          {groupIndex > 0 && <span aria-hidden className="w-px self-stretch bg-border" data-team-divider />}
          {group.persons.map((person) => {
            const isSelected = selectedIds.includes(person.id);
            const shown = personDisplay(person, teams, members.byId, t, members.loaded);
            return (
              <PersonAvatar
                key={person.id}
                name={person.name}
                color={person.color}
                imageUrl={shown.imageUrl}
                size="sm"
                selected={isSelected}
                dimmed={!isSelected}
                title={shown.title}
                inactiveLabel={shown.inactive ? t('people.inactive') : null}
                onClick={(e) => {
                  e.stopPropagation();
                  onToggle(person.id);
                }}
              />
            );
          })}
        </Fragment>
      ))}
    </div>
  );
};
