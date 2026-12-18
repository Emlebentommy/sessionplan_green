import { useId, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import { PersonAvatar } from '@/components/atoms/PersonAvatar';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/primitives/popover';
import { personDisplay, teamColor } from '@/lib/people';
import { usePlanMembers } from '@/modules/planner/planMembers';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';
import { usePlanTeams } from '@/modules/planner/planTeams';
import type { Person, Team } from '@/types/workshop';

/** Avatars rendered into the DOM at most; CSS shows 4, 2 or none of them (see `.team-pill` in index.css). */
const MAX_RENDERED_AVATARS = 6;

interface TeamPillProps {
  team: Team;
  /** All members of the team (all assigned), in plan order. */
  members: Person[];
}

/**
 * A whole team on a card: one bubble in the team's colour with its name and
 * the member avatars ("+n" for more). How many avatars show depends on the
 * width of the card header (CSS container queries on `.item-header`): 4, 2
 * or only the name. In a read-only planner, where cards cannot be opened, the
 * bubble is a button that lists the members, so they are reachable by touch
 * and keyboard too. In edit mode a click goes to the card (details dialog).
 */
export const TeamPill = ({ team, members }: TeamPillProps) => {
  const { t } = useTranslation('common');
  const readOnly = usePlannerReadOnly();
  const teams = usePlanTeams();
  const planMembers = usePlanMembers();
  const names = members.map((member) => member.name).join(', ');
  const label = t('people.teamPill', { team: team.name, names });
  const style = { '--team-color': teamColor(team) } as CSSProperties;
  const display = (person: Person) => personDisplay(person, teams, planMembers.byId, t, planMembers.loaded);
  const titleId = useId();

  const body = (
    <>
      <span className="team-pill-name">{team.name}</span>
      <span className="team-pill-avatars" aria-hidden="true">
        {members.slice(0, MAX_RENDERED_AVATARS).map((member) => (
          <PersonAvatar
            key={member.id}
            name={member.name}
            color={member.color}
            imageUrl={display(member).imageUrl}
            size="xs"
            title=""
            className={display(member).inactive ? 'team-pill-avatar person-avatar--inactive' : 'team-pill-avatar'}
          />
        ))}
      </span>
      {members.length > 4 && <span className="team-pill-more" data-limit="4" aria-hidden="true">+{members.length - 4}</span>}
      {members.length > 2 && <span className="team-pill-more" data-limit="2" aria-hidden="true">+{members.length - 2}</span>}
    </>
  );

  if (!readOnly) {
    return (
      <span className="team-pill" data-team-pill={team.id} style={style} role="group" aria-label={label} title={label}>
        {body}
      </span>
    );
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="team-pill team-pill--button"
          data-team-pill={team.id}
          style={style}
          aria-label={t('people.showTeamMembers', { team: team.name })}
          title={label}
          onClick={(event) => event.stopPropagation()}
        >
          {body}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-labelledby={titleId}
        className="w-auto min-w-[12rem] max-w-[min(20rem,calc(100vw-2rem))] p-3"
      >
        <p id={titleId} className="mb-2 text-sm font-semibold">{t('people.teamMembersTitle', { team: team.name })}</p>
        <ul className="space-y-1.5" data-team-pill-members={team.id}>
          {members.map((member) => {
            const shown = display(member);
            return (
              <li key={member.id} className="flex min-w-0 items-center gap-2 text-sm">
                <PersonAvatar
                  name={member.name}
                  color={member.color}
                  imageUrl={shown.imageUrl}
                  size="sm"
                  title={shown.title}
                  inactiveLabel={shown.inactive ? t('people.inactive') : null}
                />
                <span className={shown.inactive ? 'person-name--inactive truncate' : 'truncate'}>{member.name}</span>
              </li>
            );
          })}
        </ul>
      </PopoverContent>
    </Popover>
  );
};
