/**
 * PeopleDragOverlay — what follows the pointer while a person or team is
 * dragged from „Mitwirkende“: the person as a pill with its avatar, a team as
 * its team pill. A small badge says what dropping here would do: „+“ adds,
 * „✓“ nothing to add, „⊘“ refused; none while not over a target.
 *
 * The overlay is never hit by the pointer (targets are found under it), so
 * the page cursor comes from `data-people-drag` on <html> (index.css).
 */
import { useEffect } from 'react';
import { Ban, Check, Plus } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { PersonAvatar } from '@/components/atoms/PersonAvatar';
import { findTeam, getTeamMemberIds, personDisplay } from '@/lib/people';
import { peopleDropStateOf, type PeopleDrop, type PeopleDragData } from '@/lib/peopleDrop';
import { cn } from '@/lib/utils';
import { usePlanMembers } from '@/modules/planner/planMembers';
import type { Person, Team } from '@/types/workshop';
import { TeamPill } from './atoms/TeamPill';

interface PeopleDragOverlayProps {
  drag: PeopleDragData;
  persons: readonly Person[];
  teams: readonly Team[];
  /** What dropping where the pointer is would do (null: no target there). */
  preview: PeopleDrop | null;
}

type OverlayStatus = 'add' | 'already' | 'blocked' | '';

const statusOf = (preview: PeopleDrop | null): OverlayStatus => {
  const state = peopleDropStateOf(preview);
  if (state === 'add' || state === 'already' || state === 'blocked') return state;
  return state === 'same' ? 'already' : '';
};

const STATUS_BADGE: Record<Exclude<OverlayStatus, ''>, { className: string; Icon: typeof Plus }> = {
  add: { className: 'bg-primary text-primary-foreground', Icon: Plus },
  already: { className: 'bg-muted text-muted-foreground border', Icon: Check },
  blocked: { className: 'bg-destructive text-destructive-foreground', Icon: Ban },
};

export const PeopleDragOverlay = ({ drag, persons, teams, preview }: PeopleDragOverlayProps) => {
  const { t } = useTranslation('common');
  const planMembers = usePlanMembers();
  const status = statusOf(preview);

  // The cursor of the whole page while dragging (the overlay itself takes no pointer events).
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-people-drag', status || 'none');
    return () => root.removeAttribute('data-people-drag');
  }, [status]);

  let content = null;
  if (drag.type === 'person') {
    const person = persons.find((candidate) => candidate.id === drag.personId);
    if (person) {
      const shown = personDisplay(person, teams, planMembers.byId, t, planMembers.loaded);
      content = (
        <span className="inline-flex max-w-[16rem] items-center gap-2 rounded-full border bg-card py-1 pl-1 pr-3 text-sm font-medium shadow-lg">
          <PersonAvatar
            name={person.name}
            color={person.color}
            imageUrl={shown.imageUrl}
            size="sm"
            title=""
            className={shown.inactive ? 'person-avatar--inactive' : undefined}
          />
          <span className="min-w-0 truncate">{person.name}</span>
        </span>
      );
    }
  } else {
    const team = findTeam(teams, drag.teamId);
    const memberIds = team ? getTeamMemberIds(persons, team.id) : [];
    if (team) {
      const members = memberIds.map((id) => persons.find((person) => person.id === id)).filter((person): person is Person => !!person);
      content = (
        <span className="inline-flex rounded-full bg-card shadow-lg">
          <TeamPill team={team} members={members} />
        </span>
      );
    }
  }
  if (!content) return null;

  const badge = status ? STATUS_BADGE[status] : null;
  return (
    <div
      aria-hidden="true"
      data-people-overlay={drag.type}
      data-drop-status={status}
      className="relative inline-flex"
    >
      {content}
      {badge && (
        <span
          className={cn('absolute -left-2 -top-2 flex h-5 w-5 items-center justify-center rounded-full shadow-md', badge.className)}
        >
          <badge.Icon className="h-3 w-3" strokeWidth={2.5} />
        </span>
      )}
    </div>
  );
};
