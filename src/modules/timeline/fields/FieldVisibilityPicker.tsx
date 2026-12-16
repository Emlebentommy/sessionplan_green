import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Lock, Users } from 'lucide-react';
import { groupPersonsByTeam, isAccountId } from '@/lib/people';
import type { FieldVisibility, Person, Team } from '@/types/workshop';
import { FieldChoiceOption } from './FieldChoiceOption';

interface FieldVisibilityPickerProps {
  /** null = everyone with access to the session; otherwise the chosen persons and teams. */
  value: FieldVisibility | null;
  onChange: (value: FieldVisibility | null) => void;
  persons: Person[];
  teams: Team[];
}

/** The list without `id`, or with it. */
const toggled = (ids: readonly string[] | undefined, id: string, on: boolean): string[] =>
  on ? [...new Set([...(ids ?? []), id])] : (ids ?? []).filter((other) => other !== id);

/** `visibleTo` without empty lists (the stored form). */
const compact = ({ personIds, teamIds }: FieldVisibility): FieldVisibility => ({
  ...(personIds && personIds.length > 0 && { personIds }),
  ...(teamIds && teamIds.length > 0 && { teamIds }),
});

/**
 * "Sichtbar für" of an own field, for the session's owner only: everyone
 * with access, or only the owner plus the chosen teams and Mitwirkende.
 * People see a restricted field only through a Mitwirkende entry linked to
 * their account (directly or through its team); the server enforces it
 * everywhere (also against editors, links, exports and the AI connection).
 * Used by: FieldForm in the Fields panel.
 */
export const FieldVisibilityPicker = ({ value, onChange, persons, teams }: FieldVisibilityPickerProps) => {
  const { t } = useTranslation('fields');
  const id = useId();
  const restricted = value !== null;
  const personIds = new Set(value?.personIds ?? []);
  const teamIds = new Set(value?.teamIds ?? []);
  const selectedWithoutAccount = persons.filter((person) => personIds.has(person.id) && !isAccountId(person.userId));
  const nothingChosen = restricted && ![...personIds, ...teamIds].some((chosen) =>
    persons.some((person) => person.id === chosen) || teams.some((team) => team.id === chosen));

  const set = (next: FieldVisibility) => onChange(compact(next));

  const checkbox = (key: string, label: string, checked: boolean, onToggle: (on: boolean) => void, note?: string) => (
    <label
      key={key}
      className="flex min-w-0 cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-xs hover:bg-muted-foreground/10 [@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:py-2"
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onToggle(e.target.checked)}
        className="h-3.5 w-3.5 shrink-0 accent-primary [@media(pointer:coarse)]:h-5 [@media(pointer:coarse)]:w-5"
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {note && <span className="shrink-0 text-muted-foreground">{note}</span>}
    </label>
  );

  return (
    <fieldset className="space-y-1" data-field-visibility-picker="">
      <legend className="text-xs text-muted-foreground">{t('visibility.legend')}</legend>
      <div className="grid grid-cols-1 gap-1">
        <FieldChoiceOption
          name={`${id}-visibility`}
          value="everyone"
          label={t('visibility.everyone')}
          icon={Users}
          checked={!restricted}
          onSelect={() => onChange(null)}
        />
        <FieldChoiceOption
          name={`${id}-visibility`}
          value="selected"
          label={t('visibility.selected')}
          icon={Lock}
          checked={restricted}
          onSelect={() => onChange(value ?? {})}
        />
      </div>
      {restricted && (
        <>
          {persons.length === 0 && teams.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t('visibility.noPeople')}</p>
          ) : (
            <div role="group" aria-label={t('visibility.groupLabel')} className="max-h-48 space-y-1 overflow-y-auto rounded-md border border-border/60 bg-background/60 p-1">
              {teams.length > 0 && (
                <div role="group" aria-labelledby={`${id}-teams`}>
                  <p id={`${id}-teams`} className="px-1 text-[11px] font-medium text-muted-foreground">{t('visibility.teams')}</p>
                  {teams.map((team) => checkbox(
                    `team-${team.id}`,
                    t('visibility.teamOption', { name: team.name, members: persons.filter((person) => person.teamId === team.id).length }),
                    teamIds.has(team.id),
                    (on) => set({ ...value, teamIds: toggled(value?.teamIds, team.id, on) }),
                  ))}
                </div>
              )}
              {persons.length > 0 && (
                <div role="group" aria-labelledby={`${id}-persons`}>
                  <p id={`${id}-persons`} className="px-1 text-[11px] font-medium text-muted-foreground">{t('visibility.persons')}</p>
                  {groupPersonsByTeam(persons, teams).flatMap(({ persons: group }) => group).map((person) => checkbox(
                    `person-${person.id}`,
                    person.name,
                    personIds.has(person.id),
                    (on) => set({ ...value, personIds: toggled(value?.personIds, person.id, on) }),
                    isAccountId(person.userId) ? undefined : t('visibility.noAccount'),
                  ))}
                </div>
              )}
            </div>
          )}
          {nothingChosen && persons.length + teams.length > 0 && (
            <p className="text-xs text-muted-foreground" data-visibility-empty="">{t('visibility.onlyOwner')}</p>
          )}
          {selectedWithoutAccount.length > 0 && (
            <p className="text-xs text-muted-foreground" data-visibility-no-account="">
              {t('visibility.noAccountHint', { names: selectedWithoutAccount.map((person) => person.name).join(', ') })}
            </p>
          )}
          <p className="text-xs text-muted-foreground">{t('visibility.hint')}</p>
        </>
      )}
    </fieldset>
  );
};
