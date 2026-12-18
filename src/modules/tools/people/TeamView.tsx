/**
 * TeamView — „Neues Team“ / „Team bearbeiten“ (SIDEBAR_SPEC §3.7): name and
 * colour. Deleting keeps the members, without a team (the planner offers
 * Undo).
 */
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/primitives/input';
import { ColorPicker } from '@/components/atoms/ColorPicker';
import { useEntityFormState, type EntityFormValues } from '@/components/forms/useEntityFormState';
import type { Team } from '@/types/workshop';
import { PanelView } from '../PanelView';

interface TeamViewProps {
  team: Team | null;
  initialColor: string;
  onSave: (values: EntityFormValues) => void;
  onCancel: () => void;
  onDelete?: () => void;
}

export const TeamView = ({ team, initialColor, onSave, onCancel, onDelete }: TeamViewProps) => {
  const { t } = useTranslation('common');
  const nameId = useId();
  const editing = team !== null;
  const form = useEntityFormState({ initialName: team?.name ?? '', initialColor });

  const submit = () => {
    if (editing && !form.isDirty) {
      onCancel();
      return;
    }
    onSave(form.values());
  };

  return (
    <PanelView
      tool="people"
      view={editing ? 'team-edit' : 'team-new'}
      title={t(editing ? 'tools.view.teamEdit' : 'tools.view.teamNew')}
      listName={t('tools.people.label')}
      onCancel={onCancel}
      onSubmit={submit}
      submitLabel={t(editing ? 'tools.view.save' : 'tools.view.add')}
      canSubmit={form.canSave}
      onDelete={onDelete}
    >
      <div className="space-y-1">
        <label htmlFor={nameId} className="block text-xs font-medium text-muted-foreground">{t('tools.view.name')}</label>
        <Input
          id={nameId}
          value={form.name}
          onChange={(event) => form.setName(event.target.value)}
          placeholder={t('sidebar.teamNamePlaceholder')}
          autoComplete="off"
          className="h-8 text-sm [@media(pointer:coarse)]:h-11"
          data-panel-name=""
        />
      </div>
      <div className="space-y-1">
        <p className="text-xs font-medium text-muted-foreground">{t('tools.view.color')}</p>
        <ColorPicker value={form.color} onChange={form.setColor} />
      </div>
    </PanelView>
  );
};
