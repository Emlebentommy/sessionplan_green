/**
 * PeoplePanel — „Mitwirkende“ (SIDEBAR_SPEC §3.5): the persons of the plan
 * grouped by team (flat without teams), „Ohne Team“, a search from 8
 * persons, the drag hint, and the footer „Person“ / „Team“. A click on a
 * row opens its view („Person bearbeiten“, „Team bearbeiten“); everything
 * else is in the row's „…“. Accounts with access appear by themselves
 * (server); a person whose account lost access stays greyed as „Inaktiv“
 * while it is assigned (sorted last in its group). From lg persons and
 * teams are dragged onto blocks and rooms, persons onto teams.
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link2, Merge, Pencil, Trash2, Unlink, UserCheck, UserPlus, Users } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { InactivePersonBadge } from '@/components/atoms/InactivePersonBadge';
import { PersonAvatar } from '@/components/atoms/PersonAvatar';
import type { EntityFormValues } from '@/components/forms/useEntityFormState';
import { usePeopleDrag } from '@/hooks/useDragDropContext';
import { DEFAULT_PERSON_COLOR, DEFAULT_TEAM_COLOR } from '@/lib/workshopDefaults';
import { findTeam, groupPersonsByTeam, isAccountId, personDisplay, teamColor } from '@/lib/people';
import type { PersonMergeEnv } from '@/lib/personMerge';
import { normalizeHexColor } from '@/lib/theme/deriveAccent';
import { cn } from '@/lib/utils';
import { usePlanMembers } from '@/modules/planner/planMembers';
import type { Person, Team } from '@/types/workshop';
import { useToolsPanelEnv } from '../panelEnv';
import { PanelBody, PanelFooter, PanelHeader, PanelSearch, ToolList } from '../PanelParts';
import { RowMenu, type RowMenuItem } from '../RowMenu';
import { neighbourRowFocus } from '../rowFocus';
import { rowSelector, type PanelViewState } from '../usePanelViews';
import { MergeView } from './MergeView';
import { PeopleDragRow } from './PeopleDragRow';
import { PersonView, type PersonAccountState } from './PersonView';
import { inactiveLast, PEOPLE_SEARCH_THRESHOLD, searchPeople } from './peopleSearch';
import { TeamDropGroup } from './TeamDropGroup';
import { TeamView } from './TeamView';

export interface PeoplePanelProps {
  persons: Person[];
  teams: Team[];
  view: PanelViewState | null;
  openView: (state: PanelViewState) => void;
  closeView: (focus?: readonly (string | null | undefined)[]) => void;
  onAddPerson: (person: Omit<Person, 'id'>) => string;
  onUpdatePerson: (id: string, updates: Partial<Omit<Person, 'id'>>) => void;
  onDeletePerson: (id: string) => void;
  onAddTeam: (team: Omit<Team, 'id'>) => string;
  onUpdateTeam: (id: string, updates: Partial<Omit<Team, 'id'>>) => void;
  onDeleteTeam: (id: string) => void;
  /** Why a person may not move into this team (field visibility; everyone but the owner), or null. */
  personTeamWarning?: (person: Person, teamId: string | null) => string | null;
  /** „Mit Konto zusammenlegen …“ (stored sessions, owner and editors, once the members loaded); null: not offered. */
  mergeEnv: PersonMergeEnv | null;
}

/** A colour for styles and forms: as stored when it is a valid hex colour, else the fallback. */
const safeColor = (color: string | undefined, fallback: string) => (color && normalizeHexColor(color) ? color : fallback);

const PERSON_FALLBACK_FOCUS = '[data-people-add-person]';

export const PeoplePanel = (props: PeoplePanelProps) => {
  const { view, persons, teams, closeView } = props;
  const { t } = useTranslation('common');
  const env = useToolsPanelEnv();
  const members = usePlanMembers();

  // An open view whose person or team went (deleted, a change from elsewhere, a restore): back to the list.
  const entity = view?.entityId
    ? view.view === 'team-edit'
      ? teams.find((team) => team.id === view.entityId) ?? null
      : persons.find((person) => person.id === view.entityId) ?? null
    : null;
  const lastNameRef = useRef<string>('');
  if (entity) lastNameRef.current = entity.name;
  const gone = !!view?.entityId && !entity;
  useEffect(() => {
    if (!gone) return;
    env.announce(t('tools.gone', { name: lastNameRef.current }));
    closeView([PERSON_FALLBACK_FOCUS]);
  }, [gone, closeView, env, t]);

  if (view && !gone) {
    if (view.view === 'person-new' || view.view === 'person-edit') {
      return <PersonViewHost {...props} view={view} />;
    }
    if (view.view === 'team-new' || view.view === 'team-edit') {
      const team = view.view === 'team-edit' ? teams.find((candidate) => candidate.id === view.entityId) ?? null : null;
      return (
        <TeamView
          key={view.entityId ?? 'new'}
          team={team}
          initialColor={safeColor(team?.color, DEFAULT_TEAM_COLOR)}
          onCancel={() => closeView()}
          onSave={(values) => {
            if (team) {
              props.onUpdateTeam(team.id, { name: values.name, color: values.color });
              closeView();
            } else {
              const id = props.onAddTeam({ name: values.name, color: values.color });
              closeView([rowSelector('data-team-id', id)]);
            }
          }}
          onDelete={team ? () => {
            props.onDeleteTeam(team.id);
            closeView([PERSON_FALLBACK_FOCUS]);
          } : undefined}
        />
      );
    }
    if (view.view === 'merge' && view.entityId && props.mergeEnv) {
      const personId = view.entityId;
      return (
        <MergeView
          personId={personId}
          env={props.mergeEnv}
          onCancel={() => closeView()}
          // The person without account survives (keeps its ID).
          onDone={() => closeView([rowSelector('data-person-id', personId)])}
        />
      );
    }
  }

  return <PeopleList {...props} membersLoaded={members.loaded} />;
};

/** „Neue Person“ / „Person bearbeiten“ with the account box. */
const PersonViewHost = ({
  view,
  persons,
  teams,
  closeView,
  openView,
  onAddPerson,
  onUpdatePerson,
  onDeletePerson,
  personTeamWarning,
  mergeEnv,
}: PeoplePanelProps & { view: PanelViewState }) => {
  const { t } = useTranslation('common');
  const members = usePlanMembers();
  const person = view.view === 'person-edit' ? persons.find((candidate) => candidate.id === view.entityId) ?? null : null;
  const presetTeam = findTeam(teams, view.teamId);
  const initialTeamId = person ? findTeam(teams, person.teamId)?.id ?? null : presetTeam?.id ?? null;
  const shown = person ? personDisplay(person, teams, members.byId, t, members.loaded) : null;
  const account: PersonAccountState = !person
    ? { kind: 'none' }
    : !isAccountId(person.userId)
      ? { kind: 'none' }
      : !members.loaded
        ? { kind: 'unknown' }
        : shown?.member
          ? { kind: 'linked', accountName: shown.member.name }
          : { kind: 'inactive' };

  const save = (values: EntityFormValues) => {
    if (person) {
      onUpdatePerson(person.id, {
        name: values.name,
        color: values.color,
        ...(values.teamId !== undefined && { teamId: values.teamId ?? undefined }),
      });
      closeView();
      return;
    }
    const id = onAddPerson({ name: values.name, color: values.color, ...(values.teamId && { teamId: values.teamId }) });
    closeView([rowSelector('data-person-id', id)]);
  };

  return (
    <PersonView
      key={view.entityId ?? `new:${view.teamId ?? ''}:${view.name ?? ''}`}
      person={person}
      teams={teams}
      initialName={view.name}
      initialColor={person ? safeColor(person.color, DEFAULT_PERSON_COLOR) : safeColor(presetTeam?.color, DEFAULT_PERSON_COLOR)}
      initialTeamId={initialTeamId}
      teamWarning={person && personTeamWarning ? (teamId) => personTeamWarning(person, teamId) : undefined}
      account={account}
      onSave={save}
      onCancel={() => closeView()}
      onDelete={person ? () => {
        onDeletePerson(person.id);
        closeView([PERSON_FALLBACK_FOCUS]);
      } : undefined}
      onUseAccountName={person && account.kind === 'linked' ? () => onUpdatePerson(person.id, { name: account.accountName }) : undefined}
      onUnlink={person && account.kind === 'inactive' ? () => onUpdatePerson(person.id, { userId: undefined }) : undefined}
      onMerge={person && account.kind === 'none' && mergeEnv ? () => openView({ view: 'merge', entityId: person.id, origin: rowSelector('data-person-id', person.id) }) : undefined}
    />
  );
};

const PeopleList = ({
  persons,
  teams,
  openView,
  onUpdatePerson,
  onDeletePerson,
  onDeleteTeam,
  personTeamWarning,
  mergeEnv,
  membersLoaded,
}: PeoplePanelProps & { membersLoaded: boolean }) => {
  const { t } = useTranslation('common');
  const env = useToolsPanelEnv();
  const members = usePlanMembers();
  const peopleDrag = usePeopleDrag();
  const titleId = useId();
  const listId = useId();
  const idPrefix = useId();
  const [query, setQuery] = useState('');

  // A search empties when its panel closes.
  useEffect(() => {
    if (!env.active) setQuery('');
  }, [env.active]);

  const hasTeams = teams.length > 0;
  const displayOf = (person: Person) => personDisplay(person, [], members.byId, t, membersLoaded);
  const isInactive = (person: Person) => displayOf(person).inactive;
  const searchShown = persons.length >= PEOPLE_SEARCH_THRESHOLD || query !== '';
  const result = useMemo(
    () => searchPeople(persons, teams, query, (person) => (isAccountId(person.userId) ? members.byId.get(person.userId)?.name ?? null : null)),
    [persons, teams, query, members.byId],
  );
  const personShown = (person: Person) => !result || result.persons.has(person.id);
  const shownCount = result ? result.persons.size : persons.length;

  const openPerson = (person: Person) => openView({ view: 'person-edit', entityId: person.id, origin: rowSelector('data-person-id', person.id) });
  const openTeam = (team: Team) => openView({ view: 'team-edit', entityId: team.id, origin: rowSelector('data-team-id', team.id) });

  const personItems = (person: Person): RowMenuItem[] => {
    const shown = displayOf(person);
    const linked = isAccountId(person.userId);
    const member = shown.member;
    const items: RowMenuItem[] = [
      { key: 'edit', label: t('tools.edit'), icon: <Pencil className="h-3.5 w-3.5" />, onSelect: () => openPerson(person) },
    ];
    if (linked && member && member.name !== person.name) {
      items.push({
        key: 'account-name',
        label: t('tools.people.useAccountName'),
        icon: <UserCheck className="h-3.5 w-3.5" />,
        onSelect: () => onUpdatePerson(person.id, { name: member.name }),
      });
    }
    if (!linked && mergeEnv) {
      items.push({
        key: 'merge',
        label: t('tools.people.merge'),
        icon: <Merge className="h-3.5 w-3.5" />,
        onSelect: () => openView({ view: 'merge', entityId: person.id, origin: rowSelector('data-person-id', person.id) }),
      });
    }
    if (shown.inactive) {
      items.push({
        key: 'unlink',
        label: t('tools.people.unlink'),
        icon: <Unlink className="h-3.5 w-3.5" />,
        onSelect: () => onUpdatePerson(person.id, { userId: undefined }),
      });
    }
    // Deleting needs no confirmation: Undo restores the person with its assignments.
    items.push({
      key: 'delete',
      label: t('tools.people.deletePerson', { name: person.name }),
      icon: <Trash2 className="h-3.5 w-3.5" />,
      destructive: true,
      separatorBefore: true,
      onSelect: () => onDeletePerson(person.id),
      focusAfter: neighbourRowFocus(PERSON_FALLBACK_FOCUS),
    });
    return items;
  };

  const renderPerson = (person: Person) => {
    const shown = displayOf(person);
    const team = findTeam(teams, person.teamId);
    const linked = isAccountId(person.userId) && !!shown.member;
    const parts = [person.name, ...(team ? [team.name] : []), ...(linked ? [t('tools.people.rowLinked')] : []), ...(shown.inactive ? [t('tools.people.inactiveTitle')] : [])];
    return (
      <PeopleDragRow
        key={person.id}
        data={{ type: 'person', personId: person.id }}
        enabled={env.dragEnabled}
        rowAttributes={{ 'data-person-id': person.id }}
        onActivate={() => openPerson(person)}
        label={t('tools.people.rowEdit', { label: parts.join(', ') })}
        title={shown.title}
        handle={(
          <>
            <PersonAvatar
              name={person.name}
              color={person.color}
              imageUrl={shown.imageUrl}
              size="sm"
              title=""
              inactiveLabel={shown.inactive ? t('people.inactive') : null}
            />
            <span className={shown.inactive ? 'person-name--inactive min-w-0 flex-1 truncate' : 'min-w-0 flex-1 truncate'} data-row-name="">
              {person.name}
            </span>
            {linked && shown.member && (
              <span className="shrink-0 text-muted-foreground" title={t('tools.people.linked', { name: shown.member.name })} data-account-badge="linked">
                <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
            )}
            {shown.inactive && <InactivePersonBadge data-account-badge="inactive" className="shrink-0" />}
          </>
        )}
        actions={<RowMenu label={t('tools.rowActions', { name: person.name })} items={personItems(person)} />}
      />
    );
  };

  const renderTeamRow = (team: Team, memberCount: number, headingId: string) => (
    <PeopleDragRow
      data={{ type: 'team', teamId: team.id }}
      // A team without members has nothing to assign.
      enabled={env.dragEnabled && memberCount > 0}
      rowAttributes={{ 'data-team-id': team.id }}
      onActivate={() => openTeam(team)}
      label={t('tools.people.rowEdit', { label: `${team.name}, ${t('tools.people.teamMembers', { count: memberCount })}` })}
      title={team.name}
      handle={(
        <>
          <span aria-hidden className="h-3 w-3 shrink-0 rounded-full" style={{ backgroundColor: teamColor(team) }} />
          <span id={headingId} className="min-w-0 flex-1 truncate font-semibold" data-row-name="">{team.name}</span>
          <span className="shrink-0 text-xs tabular-nums text-muted-foreground" aria-hidden="true">{memberCount}</span>
        </>
      )}
      actions={(
        <RowMenu
          label={t('tools.rowActions', { name: team.name })}
          items={[
            {
              key: 'add',
              label: t('tools.people.addToTeam'),
              icon: <UserPlus className="h-3.5 w-3.5" />,
              onSelect: () => openView({ view: 'person-new', teamId: team.id, origin: rowSelector('data-team-id', team.id) }),
            },
            { key: 'edit', label: t('tools.edit'), icon: <Pencil className="h-3.5 w-3.5" />, onSelect: () => openTeam(team) },
            // No confirmation: the members stay, and Undo brings the team back.
            {
              key: 'delete',
              label: t('tools.people.deleteTeam', { name: team.name }),
              icon: <Trash2 className="h-3.5 w-3.5" />,
              destructive: true,
              separatorBefore: true,
              onSelect: () => onDeleteTeam(team.id),
              focusAfter: neighbourRowFocus(PERSON_FALLBACK_FOCUS),
            },
          ]}
        />
      )}
    />
  );

  const groups = hasTeams ? groupPersonsByTeam(persons, teams, { includeEmpty: true }) : [];
  // A dragged person with a team can always be dropped on „Ohne Team“: while nobody is without
  // a team, a row stands in for the group.
  const draggedPerson = peopleDrag?.type === 'person' ? persons.find((person) => person.id === peopleDrag.personId) : undefined;
  const showNoTeamTarget = hasTeams && !groups.some((group) => !group.team) && !!findTeam(teams, draggedPerson?.teamId);

  let list: ReactNode;
  if (!hasTeams) {
    list = inactiveLast(persons.filter(personShown), isInactive).map(renderPerson);
  } else {
    list = groups.map(({ team, persons: groupPersons }) => {
      const headingId = `${idPrefix}-${team?.id ?? 'none'}`;
      const shownPersons = inactiveLast(groupPersons.filter(personShown), isInactive);
      if (!team) {
        if (shownPersons.length === 0) return null;
        return (
          <TeamDropGroup
            key="none"
            teamId={null}
            persons={persons}
            teams={teams}
            teamWarning={personTeamWarning}
            labelledBy={headingId}
            className="tools-people-group"
            header={(
              <div id={headingId} className="tools-subheading px-2 pb-1 pt-2 text-xs font-semibold text-muted-foreground">
                {t('tools.people.noTeam')}
              </div>
            )}
          >
            {shownPersons.map(renderPerson)}
          </TeamDropGroup>
        );
      }
      if (result && !result.teams.has(team.id)) return null;
      return (
        <TeamDropGroup
          key={team.id}
          teamId={team.id}
          color={teamColor(team)}
          persons={persons}
          teams={teams}
          teamWarning={personTeamWarning}
          labelledBy={headingId}
          className="tools-people-group"
          header={renderTeamRow(team, groupPersons.length, headingId)}
        >
          <div className="ml-3.5 border-l-2 pl-1.5" style={{ borderColor: teamColor(team) }}>
            {shownPersons.map(renderPerson)}
            {groupPersons.length === 0 && (
              <p className="px-2 py-1 text-xs text-muted-foreground">{t('tools.people.teamEmpty')}</p>
            )}
          </div>
        </TeamDropGroup>
      );
    });
  }

  const hint = persons.length === 0
    ? null
    : env.isLg
      ? env.finePointer
        ? t(hasTeams ? 'tools.people.dragHint' : 'tools.people.dragHintNoTeams')
        : t('tools.people.dragHintTouch')
      : t(env.finePointer ? 'tools.people.clickHint' : 'tools.people.tapHint');

  return (
    <>
      <PanelHeader
        tool="people"
        title={t('tools.people.label')}
        titleId={titleId}
        count={persons.length}
        countLabel={t('tools.people.count', { count: persons.length })}
        closeLabel={t('tools.people.close')}
        onClose={env.close}
      />
      {searchShown && (
        <PanelSearch
          value={query}
          onChange={setQuery}
          placeholder={t('tools.people.search')}
          controls={listId}
          count={result ? shownCount : null}
        />
      )}
      <PanelBody>
        <div id={listId} className="pb-3 pt-1">
          {persons.length === 0 ? (
            <p className="px-3 py-3 text-sm text-muted-foreground" data-people-empty="">{t('tools.people.empty')}</p>
          ) : result && shownCount === 0 && (!hasTeams || result.teams.size === 0) ? (
            <div className="space-y-1 px-3 py-3 text-sm text-muted-foreground" role="status">
              <p>{t('tools.people.noMatch')}</p>
              <Button
                type="button"
                variant="link"
                size="none"
                className="h-auto whitespace-normal px-0 text-left text-sm"
                onClick={() => openView({ view: 'person-new', name: query.trim(), origin: '[data-tools-search]' })}
              >
                {t('tools.people.addNamed', { name: query.trim() })}
              </Button>
            </div>
          ) : (
            <ToolList as="div" labelledBy={titleId} className={cn(env.placement === 'dock' && 'tools-people-columns')}>
              {list}
            </ToolList>
          )}
          {showNoTeamTarget && (
            <TeamDropGroup
              teamId={null}
              persons={persons}
              teams={teams}
              teamWarning={personTeamWarning}
              labelledBy={`${idPrefix}-none-target`}
              className="mx-3 my-1 border border-dashed border-muted-foreground/40"
            >
              <div id={`${idPrefix}-none-target`} className="px-3 py-2 text-xs font-medium text-muted-foreground">
                {t('people.drop.noTeamTarget')}
              </div>
            </TeamDropGroup>
          )}
          {hint && (
            <p className="px-3 pt-2 text-xs text-muted-foreground" data-people-drag-hint="">{hint}</p>
          )}
        </div>
      </PanelBody>
      <PanelFooter>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="flex-1 gap-1.5"
          aria-label={t('tools.people.addPersonAria')}
          onClick={() => openView({ view: 'person-new', origin: PERSON_FALLBACK_FOCUS })}
          data-people-add-person=""
        >
          <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
          {t('tools.people.addPerson')}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="flex-1 gap-1.5"
          aria-label={t('tools.people.addTeamAria')}
          onClick={() => openView({ view: 'team-new', origin: '[data-people-add-team]' })}
          data-people-add-team=""
        >
          <Users className="h-3.5 w-3.5" aria-hidden="true" />
          {t('tools.people.addTeam')}
        </Button>
      </PanelFooter>
    </>
  );
};
