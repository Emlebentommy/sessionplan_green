import { useId, useState } from 'react';
import { Button } from '@/components/primitives/button';
import { Link2, Pencil, Plus, Trash2, Unlink, UserCheck, Users, UserX } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Person, Team } from '@/types/workshop';
import { SidebarSectionHeader } from './SidebarSectionHeader';
import { InlineEntityForm } from './InlineEntityForm';
import { SidebarRowActions } from './SidebarRowActions';
import { PersonAvatar } from '@/components/atoms/PersonAvatar';
import { DEFAULT_PERSON_COLOR, DEFAULT_TEAM_COLOR } from '@/lib/workshopDefaults';
import { findTeam, groupPersonsByTeam, isAccountId, personDisplay, teamColor } from '@/lib/people';
import { normalizeHexColor } from '@/lib/theme/deriveAccent';
import { usePlanMembers } from '@/modules/planner/planMembers';

interface PersonsPanelProps {
  persons: Person[];
  /** The plan's teams; the persons are grouped by them as soon as there is one. */
  teams?: Team[];
  isOpen: boolean;
  onToggle: () => void;
  /** `teamId`: the team of the new person, or null for none. */
  onAddPerson: (name: string, color: string, teamId: string | null) => void;
  editingPersonId: string | null;
  onStartEditPerson: (id: string) => void;
  /** `teamId` is undefined while the plan has no teams (the team stays as it is), else the chosen team or null. */
  onUpdatePerson: (id: string, name: string, color: string, teamId?: string | null) => void;
  onDeletePerson: (id: string) => void;
  /**
   * Account actions of a linked person: take over the account's name
   * (`{ name }`) or unlink it (`{ userId: undefined }`). Without it they are not offered.
   */
  onChangePersonAccount?: (id: string, updates: Pick<Partial<Person>, 'name' | 'userId'>) => void;
  /**
   * Why a person may not move into this team (it would let another account
   * read a restricted field; only the session's owner may), or null. The edit
   * form shows the hint and cannot be saved with that team.
   */
  teamChangeWarning?: (person: Person, teamId: string | null) => string | null;
  showNewPersonForm: boolean;
  newPersonColor: string;
  onShowNewPersonForm: () => void;
  onHideNewPersonForm: () => void;
  /** Team actions; without `onAddTeam` the panel offers no teams. */
  onAddTeam?: (name: string, color: string) => void;
  onUpdateTeam?: (id: string, name: string, color: string) => void;
  onDeleteTeam?: (id: string) => void;
}

/** A person's colour for styles and forms: the colour as stored when it is a valid hex colour, else the fallback. */
const safeColor = (color: string, fallback: string) => (normalizeHexColor(color) ? color : fallback);

/**
 * Sidebar section "Mitwirkende": the persons of the plan and their teams.
 * Without teams it is a flat list; with teams the persons are grouped under
 * their team (in plan order), followed by "Ohne Team". Teams are created,
 * renamed, recoloured and deleted here (deleting keeps the members, without a
 * team; the planner offers Undo). A person changes team in its edit form.
 */
export const PersonsPanel = ({
  persons,
  teams = [],
  isOpen,
  onToggle,
  onAddPerson,
  editingPersonId,
  onStartEditPerson,
  onUpdatePerson,
  onDeletePerson,
  onChangePersonAccount,
  teamChangeWarning,
  showNewPersonForm,
  newPersonColor,
  onShowNewPersonForm,
  onHideNewPersonForm,
  onAddTeam,
  onUpdateTeam,
  onDeleteTeam,
}: PersonsPanelProps) => {
  const { t } = useTranslation('common');
  const members = usePlanMembers();
  const idPrefix = useId();
  const [editingTeamId, setEditingTeamId] = useState<string | null>(null);
  const [showNewTeamForm, setShowNewTeamForm] = useState(false);
  /** The team whose "+ Person" form is open. */
  const [addingToTeamId, setAddingToTeamId] = useState<string | null>(null);

  const hasTeams = teams.length > 0;
  const teamSelect = hasTeams ? (initialTeamId: string | null) => ({ teams, initialTeamId }) : null;

  /** Account actions of a linked person (sidebar row menu and edit form). */
  const accountActions = (person: Person) => {
    const member = personDisplay(person, teams, members.byId, t).member;
    const linked = isAccountId(person.userId);
    return {
      member,
      linked,
      // Only while the account has access and is named differently.
      canUseAccountName: !!onChangePersonAccount && !!member && member.name !== person.name,
      canUnlink: !!onChangePersonAccount && linked,
    };
  };

  /** Linked: a link icon; the account has no access (any more): a muted crossed-out person. */
  const renderAccountBadge = (person: Person) => {
    const { member, linked } = accountActions(person);
    if (!linked || !members.loaded) return null;
    const text = member ? t('sidebar.linkedAccount', { name: member.name }) : t('sidebar.linkedNoAccess');
    const Icon = member ? Link2 : UserX;
    return (
      <span className="shrink-0 text-muted-foreground" title={text} data-account-badge={member ? 'linked' : 'no-access'}>
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        <span className="sr-only">{text}</span>
      </span>
    );
  };

  const renderAccountFooter = (person: Person) => {
    const { member, linked, canUseAccountName, canUnlink } = accountActions(person);
    if (!linked || !onChangePersonAccount) return null;
    return (
      <div className="space-y-1 px-2 text-xs text-muted-foreground" data-account-footer="">
        <p className="truncate">{member ? t('sidebar.accountLabel', { name: member.name }) : t('sidebar.linkedNoAccess')}</p>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {canUseAccountName && member && (
            <Button type="button" variant="link" size="none" className="h-auto px-0 text-xs"
              onClick={() => onChangePersonAccount(person.id, { name: member.name })}>
              {t('sidebar.useAccountName')}
            </Button>
          )}
          {canUnlink && (
            <Button type="button" variant="link" size="none" className="h-auto px-0 text-xs"
              onClick={() => onChangePersonAccount(person.id, { userId: undefined })}>
              {t('sidebar.unlinkAccount')}
            </Button>
          )}
        </div>
      </div>
    );
  };

  const renderPerson = (person: Person) => {
    if (editingPersonId === person.id) {
      return (
        <InlineEntityForm
          key={person.id}
          initialName={person.name}
          initialColor={person.color}
          namePlaceholder={t('sidebar.addPerson')}
          nameLabel={t('sidebar.personNameLabel')}
          label={t('sidebar.editPerson')}
          onSave={(name, color, teamId) => onUpdatePerson(person.id, name, color, teamId)}
          onCancel={() => onStartEditPerson(person.id)}
          onDelete={() => onDeletePerson(person.id)}
          teamSelect={teamSelect && {
            ...teamSelect(findTeam(teams, person.teamId)?.id ?? null),
            ...(teamChangeWarning && { warning: (teamId: string | null) => teamChangeWarning(person, teamId) }),
          }}
          footer={renderAccountFooter(person)}
        />
      );
    }
    // The team is visible in the panel itself: the tooltip names only the person (and a differing account).
    const shown = personDisplay(person, [], members.byId, t);
    const { member, canUseAccountName, canUnlink } = accountActions(person);
    return (
      <div key={person.id} className="sidebar-item sidebar-item-static group/row relative">
        <PersonAvatar name={person.name} color={person.color} imageUrl={shown.imageUrl} size="sm" title={shown.title} />
        <span className="min-w-0 flex-1 truncate" title={shown.title}>{person.name}</span>
        {renderAccountBadge(person)}
        <SidebarRowActions
          menuLabel={t('sidebar.rowActions', { name: person.name })}
          actions={[
            {
              key: 'edit',
              label: t('sidebar.editPersonNamed', { name: person.name }),
              icon: <Pencil className="h-3 w-3 text-muted-foreground" />,
              onSelect: () => onStartEditPerson(person.id),
            },
            ...(canUseAccountName && member ? [{
              key: 'account-name',
              label: t('sidebar.useAccountNameOf', { name: person.name, account: member.name }),
              icon: <UserCheck className="h-3 w-3 text-muted-foreground" />,
              onSelect: () => onChangePersonAccount?.(person.id, { name: member.name }),
            }] : []),
            ...(canUnlink ? [{
              key: 'unlink',
              label: t('sidebar.unlinkAccountOf', { name: person.name }),
              icon: <Unlink className="h-3 w-3 text-muted-foreground" />,
              onSelect: () => onChangePersonAccount?.(person.id, { userId: undefined }),
            }] : []),
            // Deleting needs no confirmation: Undo restores the person with its assignments.
            {
              key: 'delete',
              label: t('sidebar.deletePersonNamed', { name: person.name }),
              icon: <Trash2 className="h-3 w-3 text-destructive-text" />,
              destructive: true,
              onSelect: () => onDeletePerson(person.id),
            },
          ]}
        />
      </div>
    );
  };

  const renderTeamHeader = (team: Team, memberCount: number, headingId: string) =>
    editingTeamId === team.id ? (
      <InlineEntityForm
        initialName={team.name}
        initialColor={safeColor(team.color, DEFAULT_TEAM_COLOR)}
        namePlaceholder={t('sidebar.teamNamePlaceholder')}
        nameLabel={t('sidebar.teamNameLabel')}
        label={t('sidebar.editTeam')}
        onSave={(name, color) => {
          onUpdateTeam?.(team.id, name, color);
          setEditingTeamId(null);
        }}
        onCancel={() => setEditingTeamId(null)}
        onDelete={onDeleteTeam && (() => {
          onDeleteTeam(team.id);
          setEditingTeamId(null);
        })}
      />
    ) : (
      <div className="sidebar-item sidebar-item-static group/row relative" data-team-id={team.id}>
        <span
          aria-hidden
          className="h-3 w-3 shrink-0 rounded-full"
          style={{ backgroundColor: teamColor(team) }}
        />
        <span id={headingId} className="min-w-0 flex-1 truncate font-medium" title={team.name}>{team.name}</span>
        <span className="text-xs text-muted-foreground">
          <span aria-hidden>{memberCount}</span>
          <span className="sr-only">{t('sidebar.teamMembers', { count: memberCount })}</span>
        </span>
        <SidebarRowActions
          menuLabel={t('sidebar.rowActions', { name: team.name })}
          actions={[
            {
              key: 'add',
              label: t('sidebar.addPersonToTeam', { team: team.name }),
              icon: <Plus className="h-3 w-3 text-muted-foreground" />,
              onSelect: () => {
                setAddingToTeamId(team.id);
                onHideNewPersonForm();
              },
            },
            ...(onUpdateTeam ? [{
              key: 'edit',
              label: t('sidebar.editTeamNamed', { name: team.name }),
              icon: <Pencil className="h-3 w-3 text-muted-foreground" />,
              onSelect: () => setEditingTeamId(team.id),
            }] : []),
            // No confirmation: the members stay, and Undo brings the team back.
            ...(onDeleteTeam ? [{
              key: 'delete',
              label: t('sidebar.deleteTeamNamed', { name: team.name }),
              icon: <Trash2 className="h-3 w-3 text-destructive-text" />,
              destructive: true,
              onSelect: () => onDeleteTeam(team.id),
            }] : []),
          ]}
        />
      </div>
    );

  return (
    <div className="sidebar-panel">
      <SidebarSectionHeader
        icon={Users}
        label={
          <>
            {t('sidebar.persons')}
            {persons.length > 0 && (
              <span className="text-xs bg-muted px-1.5 py-0.5 rounded">
                {persons.length}
              </span>
            )}
          </>
        }
        isOpen={isOpen}
        onClick={onToggle}
      />

      {isOpen && (
        <div className="sidebar-section">
          {hasTeams
            ? groupPersonsByTeam(persons, teams, { includeEmpty: true }).map(({ team, persons: members }) => {
                const headingId = `${idPrefix}-${team?.id ?? 'none'}`;
                if (!team) {
                  return (
                    <div key="none" role="group" aria-labelledby={headingId}>
                      <div id={headingId} className="px-3 pt-2 pb-1 text-xs font-medium text-muted-foreground">
                        {t('sidebar.noTeam')}
                      </div>
                      {members.map(renderPerson)}
                    </div>
                  );
                }
                return (
                  <div key={team.id} role="group" aria-labelledby={headingId}>
                    {renderTeamHeader(team, members.length, headingId)}
                    <div
                      className="ml-5 border-l-2 pl-1"
                      style={{ borderColor: teamColor(team) }}
                    >
                      {members.map(renderPerson)}
                      {members.length === 0 && addingToTeamId !== team.id && (
                        <p className="px-3 py-1 text-xs text-muted-foreground">{t('sidebar.teamEmpty')}</p>
                      )}
                      {addingToTeamId === team.id && (
                        <InlineEntityForm
                          initialName=""
                          initialColor={safeColor(team.color, DEFAULT_PERSON_COLOR)}
                          namePlaceholder={t('sidebar.addPerson')}
                          nameLabel={t('sidebar.personNameLabel')}
                          submitLabel={t('sidebar.addSubmit')}
                          label={t('sidebar.addPersonToTeam', { team: team.name })}
                          onSave={(name, color, teamId) => {
                            onAddPerson(name, color, teamId === undefined ? team.id : teamId);
                            setAddingToTeamId(null);
                          }}
                          onCancel={() => setAddingToTeamId(null)}
                          teamSelect={{ teams, initialTeamId: team.id }}
                        />
                      )}
                    </div>
                  </div>
                );
              })
            : persons.map(renderPerson)}

          {showNewPersonForm ? (
            <InlineEntityForm
              initialName=""
              initialColor={newPersonColor || DEFAULT_PERSON_COLOR}
              namePlaceholder={t('sidebar.addPerson')}
              nameLabel={t('sidebar.personNameLabel')}
              submitLabel={t('sidebar.addSubmit')}
              label={t('sidebar.addPerson')}
              onSave={(name, color, teamId) => onAddPerson(name, color, teamId ?? null)}
              onCancel={onHideNewPersonForm}
              teamSelect={teamSelect?.(null)}
            />
          ) : (
            <Button variant="plain" size="none"
              onClick={() => {
                setAddingToTeamId(null);
                onShowNewPersonForm();
              }}
              className="sidebar-item text-muted-foreground hover:text-foreground"
            >
              <Plus className="h-4 w-4" />
              <span>{t('sidebar.addPerson')}</span>
            </Button>
          )}

          {onAddTeam && (showNewTeamForm ? (
            <InlineEntityForm
              initialName=""
              initialColor={DEFAULT_TEAM_COLOR}
              namePlaceholder={t('sidebar.teamNamePlaceholder')}
              nameLabel={t('sidebar.teamNameLabel')}
              submitLabel={t('sidebar.addSubmit')}
              label={t('sidebar.addTeam')}
              onSave={(name, color) => {
                onAddTeam(name, color);
                setShowNewTeamForm(false);
              }}
              onCancel={() => setShowNewTeamForm(false)}
            />
          ) : (
            <Button variant="plain" size="none"
              onClick={() => setShowNewTeamForm(true)}
              className="sidebar-item text-muted-foreground hover:text-foreground"
            >
              <Plus className="h-4 w-4" />
              <span>{t('sidebar.addTeam')}</span>
            </Button>
          ))}
        </div>
      )}
    </div>
  );
};
