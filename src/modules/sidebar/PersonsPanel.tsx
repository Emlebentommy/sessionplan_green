import { useId, useState, type ReactNode } from 'react';
import { Button } from '@/components/primitives/button';
import { Pencil, Plus, Trash2, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Person, Team } from '@/types/workshop';
import { SidebarSectionHeader } from './SidebarSectionHeader';
import { InlineEntityForm } from './InlineEntityForm';
import { PersonAvatar } from '@/components/atoms/PersonAvatar';
import { cn } from '@/lib/utils';
import { DEFAULT_PERSON_COLOR, DEFAULT_TEAM_COLOR } from '@/lib/workshopDefaults';
import { findTeam, groupPersonsByTeam } from '@/lib/people';
import { normalizeHexColor } from '@/lib/theme/deriveAccent';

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
  showNewPersonForm: boolean;
  newPersonColor: string;
  onShowNewPersonForm: () => void;
  onHideNewPersonForm: () => void;
  /** Team actions; without `onAddTeam` the panel offers no teams. */
  onAddTeam?: (name: string, color: string) => void;
  onUpdateTeam?: (id: string, name: string, color: string) => void;
  onDeleteTeam?: (id: string) => void;
}

/** A colour for styles and forms: the colour as stored when it is a valid hex colour, else the fallback. */
const safeColor = (color: string, fallback: string) => (normalizeHexColor(color) ? color : fallback);

/** Hover/focus action of a sidebar row (pencil, trash, plus). */
const RowAction = ({
  label,
  onClick,
  destructive = false,
  children,
}: {
  label: string;
  onClick: () => void;
  destructive?: boolean;
  children: ReactNode;
}) => (
  <Button variant="plain" size="none"
    onClick={(e) => {
      e.stopPropagation();
      onClick();
    }}
    className={cn(
      'sidebar-action p-1 rounded transition-opacity',
      destructive ? 'hover:bg-destructive/10' : 'hover:bg-muted-foreground/10',
    )}
    title={label}
    aria-label={label}
  >
    {children}
  </Button>
);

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
  showNewPersonForm,
  newPersonColor,
  onShowNewPersonForm,
  onHideNewPersonForm,
  onAddTeam,
  onUpdateTeam,
  onDeleteTeam,
}: PersonsPanelProps) => {
  const { t } = useTranslation('common');
  const idPrefix = useId();
  const [editingTeamId, setEditingTeamId] = useState<string | null>(null);
  const [showNewTeamForm, setShowNewTeamForm] = useState(false);
  /** The team whose "+ Person" form is open. */
  const [addingToTeamId, setAddingToTeamId] = useState<string | null>(null);

  const hasTeams = teams.length > 0;
  const teamSelect = hasTeams ? (initialTeamId: string | null) => ({ teams, initialTeamId }) : null;

  const renderPerson = (person: Person) =>
    editingPersonId === person.id ? (
      <InlineEntityForm
        key={person.id}
        initialName={person.name}
        initialColor={person.color}
        namePlaceholder={t('sidebar.addPerson')}
        label={t('sidebar.editPerson')}
        onSave={(name, color, teamId) => onUpdatePerson(person.id, name, color, teamId)}
        onCancel={() => onStartEditPerson(person.id)}
        onDelete={() => onDeletePerson(person.id)}
        teamSelect={teamSelect?.(findTeam(teams, person.teamId)?.id ?? null)}
      />
    ) : (
      <div key={person.id} className="sidebar-item sidebar-item-static group">
        <PersonAvatar name={person.name} color={person.color} size="sm" />
        <span className="flex-1 truncate">{person.name}</span>
        <RowAction label={t('sidebar.modify')} onClick={() => onStartEditPerson(person.id)}>
          <Pencil className="h-3 w-3 text-muted-foreground" />
        </RowAction>
        {/* Deleting needs no confirmation: Undo restores the person with its assignments. */}
        <RowAction label={t('actions.delete')} onClick={() => onDeletePerson(person.id)} destructive>
          <Trash2 className="h-3 w-3 text-destructive-text" />
        </RowAction>
      </div>
    );

  const renderTeamHeader = (team: Team, memberCount: number, headingId: string) =>
    editingTeamId === team.id ? (
      <InlineEntityForm
        initialName={team.name}
        initialColor={safeColor(team.color, DEFAULT_TEAM_COLOR)}
        namePlaceholder={t('sidebar.teamNamePlaceholder')}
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
      <div className="sidebar-item sidebar-item-static group" data-team-id={team.id}>
        <span
          aria-hidden
          className="h-3 w-3 shrink-0 rounded-full"
          style={{ backgroundColor: safeColor(team.color, DEFAULT_TEAM_COLOR) }}
        />
        <span id={headingId} className="flex-1 truncate font-medium">{team.name}</span>
        <span className="text-xs text-muted-foreground">
          <span aria-hidden>{memberCount}</span>
          <span className="sr-only">{t('sidebar.teamMembers', { count: memberCount })}</span>
        </span>
        <RowAction
          label={t('sidebar.addPersonToTeam', { team: team.name })}
          onClick={() => {
            setAddingToTeamId(team.id);
            onHideNewPersonForm();
          }}
        >
          <Plus className="h-3 w-3 text-muted-foreground" />
        </RowAction>
        {onUpdateTeam && (
          <RowAction label={t('sidebar.editTeam')} onClick={() => setEditingTeamId(team.id)}>
            <Pencil className="h-3 w-3 text-muted-foreground" />
          </RowAction>
        )}
        {/* No confirmation: the members stay, and Undo brings the team back. */}
        {onDeleteTeam && (
          <RowAction label={t('sidebar.deleteTeam')} onClick={() => onDeleteTeam(team.id)} destructive>
            <Trash2 className="h-3 w-3 text-destructive-text" />
          </RowAction>
        )}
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
                      style={{ borderColor: safeColor(team.color, DEFAULT_TEAM_COLOR) }}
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
