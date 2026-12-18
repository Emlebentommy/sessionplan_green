/**
 * TeamDropGroup — a team of „Mitwirkende“ (its header and members), or
 * „Ohne Team“ (`teamId: null`), as a target for a person dragged onto it: the
 * person moves into that team. Enabled only while a person is dragged.
 *
 * While the person hovers, the group shows what dropping does: highlighted
 * in the team's colour (moves), nothing (already in it), or refused with the
 * reason under the header — the person form's field-visibility check
 * (`teamWarning`), so dragging and the form always agree.
 */
import type { CSSProperties, ReactNode } from 'react';
import { useDroppable } from '@dnd-kit/core';
import { usePeopleDrag } from '@/hooks/useDragDropContext';
import { peopleDropStateOf, resolvePeopleDrop, TEAM_TARGET, teamTargetId } from '@/lib/peopleDrop';
import { cn } from '@/lib/utils';
import type { TeamTargetData } from '@/types/dnd';
import type { Person, Team } from '@/types/workshop';

interface TeamDropGroupProps {
  /** The team, or null for „Ohne Team“. */
  teamId: string | null;
  /** The team's colour (`#rrggbb`) for the highlight; „Ohne Team“ uses the primary colour. */
  color?: string;
  persons: readonly Person[];
  teams: readonly Team[];
  /** Why a person may not move into this team (field visibility), or null; absent for the owner. */
  teamWarning?: (person: Person, teamId: string | null) => string | null;
  /** Labels the group (`role="group"`). */
  labelledBy?: string;
  /** Above the reason a drop would be refused (the team header). */
  header?: ReactNode;
  children?: ReactNode;
  className?: string;
}

export const TeamDropGroup = ({
  teamId,
  color,
  persons,
  teams,
  teamWarning,
  labelledBy,
  header,
  children,
  className,
}: TeamDropGroupProps) => {
  const drag = usePeopleDrag();
  const personDrag = drag?.type === 'person' ? drag : null;
  const data: TeamTargetData = { type: TEAM_TARGET, teamId };
  const { setNodeRef, isOver } = useDroppable({ id: teamTargetId(teamId), disabled: !personDrag, data });
  const drop = isOver && personDrag
    ? resolvePeopleDrop(personDrag, { kind: 'team', teamId }, { items: [], persons, teams, teamWarning })
    : null;
  const state = peopleDropStateOf(drop);
  return (
    <div
      ref={setNodeRef}
      role="group"
      aria-labelledby={labelledBy}
      data-team-drop={personDrag ? teamId ?? 'none' : undefined}
      data-drop-state={state ?? undefined}
      style={color ? ({ '--team-drop-color': color } as CSSProperties) : undefined}
      className={cn('team-drop-group rounded-lg', className)}
    >
      {header}
      {drop?.kind === 'blocked' && (
        <p role="status" data-team-drop-warning="" className="px-3 pb-1 text-xs text-destructive-text">
          {drop.message}
        </p>
      )}
      {children}
    </div>
  );
};
