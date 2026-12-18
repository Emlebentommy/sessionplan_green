/**
 * PersonView — „Neue Person“ / „Person bearbeiten“ (SIDEBAR_SPEC §3.7):
 * name, colour, team (when the plan has teams; a team change that would let
 * another account read a restricted field cannot be saved by anyone but the
 * owner) and, when editing, the account box: linked (and „Kontonamen
 * übernehmen“ when the names differ), inactive („Verknüpfung lösen“) or no
 * account („Mit Konto zusammenlegen …“).
 */
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/primitives/input';
import { Button } from '@/components/primitives/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/primitives/select';
import { ColorPicker } from '@/components/atoms/ColorPicker';
import { useEntityFormState, type EntityFormValues } from '@/components/forms/useEntityFormState';
import type { Person, Team } from '@/types/workshop';
import { PanelView } from '../PanelView';

/** Value of „Ohne Team“ (a Radix Select item cannot have an empty value). */
const NO_TEAM = '__none__';

export type PersonAccountState =
  | { kind: 'linked'; accountName: string }
  | { kind: 'inactive' }
  | { kind: 'none' }
  /** Linked, but who has access is not known yet (members loading): nothing is claimed. */
  | { kind: 'unknown' };

interface PersonViewProps {
  /** The person edited; null for „Neue Person“. */
  person: Person | null;
  teams: Team[];
  initialName?: string;
  initialColor: string;
  initialTeamId: string | null;
  /** Why a chosen team cannot be saved (field visibility), or null. */
  teamWarning?: (teamId: string | null) => string | null;
  account: PersonAccountState;
  onSave: (values: EntityFormValues) => void;
  onCancel: () => void;
  onDelete?: () => void;
  onUseAccountName?: () => void;
  onUnlink?: () => void;
  /** „Mit Konto zusammenlegen …“ (no account; stored sessions once the members loaded). */
  onMerge?: () => void;
}

export const PersonView = ({
  person,
  teams,
  initialName = '',
  initialColor,
  initialTeamId,
  teamWarning,
  account,
  onSave,
  onCancel,
  onDelete,
  onUseAccountName,
  onUnlink,
  onMerge,
}: PersonViewProps) => {
  const { t } = useTranslation('common');
  const nameId = useId();
  const teamLabelId = useId();
  const editing = person !== null;
  const form = useEntityFormState({
    initialName: person?.name ?? initialName,
    initialColor,
    teamSelect: { teams, initialTeamId, warning: teamWarning },
  });
  // A new person may start with a name (search without hits): that alone is no change to save.
  const canSubmit = form.canSave;

  const submit = () => {
    if (editing && !form.isDirty) {
      onCancel();
      return;
    }
    onSave(form.values());
  };

  const accountBox = editing && account.kind !== 'unknown' ? (
    <div className="space-y-1 rounded-md border bg-muted/40 p-2.5 text-xs" data-account-box={account.kind}>
      {account.kind === 'linked' && (
        <>
          <p className="font-medium text-foreground">{t('tools.account.linked', { name: account.accountName })}</p>
          <p className="text-muted-foreground">{t('tools.account.linkedHint')}</p>
          {onUseAccountName && account.accountName !== person.name && (
            <Button type="button" variant="link" size="none" className="h-auto px-0 text-xs" onClick={onUseAccountName}>
              {t('tools.people.useAccountName')}
            </Button>
          )}
        </>
      )}
      {account.kind === 'inactive' && (
        <>
          <p className="font-medium text-foreground">{t('tools.account.inactive')}</p>
          <p className="text-muted-foreground">{t('tools.account.inactiveHint')}</p>
          {onUnlink && (
            <Button type="button" variant="link" size="none" className="h-auto px-0 text-xs" onClick={onUnlink}>
              {t('tools.people.unlink')}
            </Button>
          )}
        </>
      )}
      {account.kind === 'none' && (
        <>
          <p className="font-medium text-foreground">{t('tools.account.none')}</p>
          <p className="text-muted-foreground">{t('tools.account.noneHint')}</p>
          {onMerge && (
            <Button type="button" variant="link" size="none" className="h-auto px-0 text-xs" onClick={onMerge} data-account-merge="">
              {t('tools.people.merge')}
            </Button>
          )}
        </>
      )}
    </div>
  ) : null;

  return (
    <PanelView
      tool="people"
      view={editing ? 'person-edit' : 'person-new'}
      title={t(editing ? 'tools.view.personEdit' : 'tools.view.personNew')}
      listName={t('tools.people.label')}
      onCancel={onCancel}
      onSubmit={submit}
      submitLabel={t(editing ? 'tools.view.save' : 'tools.view.add')}
      canSubmit={canSubmit}
      onDelete={onDelete}
    >
      <div className="space-y-1">
        <label htmlFor={nameId} className="block text-xs font-medium text-muted-foreground">{t('tools.view.name')}</label>
        <Input
          id={nameId}
          value={form.name}
          onChange={(event) => form.setName(event.target.value)}
          placeholder={t('tools.view.personPlaceholder')}
          autoComplete="off"
          className="h-8 text-sm [@media(pointer:coarse)]:h-11"
          data-panel-name=""
        />
      </div>
      <div className="space-y-1">
        <p className="text-xs font-medium text-muted-foreground">{t('tools.view.color')}</p>
        <ColorPicker value={form.color} onChange={form.setColor} />
      </div>
      {form.showTeamSelect && (
        <div className="space-y-1">
          <p id={teamLabelId} className="text-xs font-medium text-muted-foreground">{t('tools.view.team')}</p>
          <Select value={form.teamId ?? NO_TEAM} onValueChange={(value) => form.setTeamId(value === NO_TEAM ? null : value)}>
            <SelectTrigger
              aria-labelledby={teamLabelId}
              aria-describedby={form.teamWarning ? `${teamLabelId}-warning` : undefined}
              className="h-8 text-sm [@media(pointer:coarse)]:h-11"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NO_TEAM}>{t('tools.view.noTeam')}</SelectItem>
              {teams.map((team) => (
                <SelectItem key={team.id} value={team.id}>{team.name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          {form.teamWarning && (
            <p id={`${teamLabelId}-warning`} role="status" className="text-xs text-destructive-text" data-team-warning="">
              {form.teamWarning}
            </p>
          )}
        </div>
      )}
      {accountBox}
    </PanelView>
  );
};
