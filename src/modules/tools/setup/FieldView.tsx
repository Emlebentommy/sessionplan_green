/**
 * FieldView — „Neues Feld“ / „Feld bearbeiten“ and „Notizen“ (SIDEBAR_SPEC
 * §3.7): name, type (Text · Links · Dateien; fixed once created), the width
 * on the card, and who sees the field: the owner chooses („Sichtbar für“);
 * everyone else reads who sees it (new fields of editors are visible to
 * all). „Notizen“ is built in: only its width changes.
 */
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react';
import { Input } from '@/components/primitives/input';
import { FIELD_TYPES, MAX_FIELD_NAME_LENGTH, fieldWidthChoice, isRestrictedField, type FieldWidthChoice } from '@/lib/plan-fields';
import type { FieldWidth, Person, PlanField, Team } from '@/types/workshop';
import { FIELD_TYPE_ICONS } from '@/modules/timeline/fields/fieldIcons';
import { FieldChoiceOption } from '@/modules/timeline/fields/FieldChoiceOption';
import { useFieldFormState, type FieldFormValues } from '@/modules/timeline/fields/useFieldFormState';
import { FieldVisibilityPicker } from '@/modules/timeline/fields/FieldVisibilityPicker';
import { FieldWidthPicker } from '@/modules/timeline/fields/FieldWidthPicker';
import { PanelView } from '../PanelView';

interface FieldViewProps {
  /** The field edited; null for „Neues Feld“. */
  field: PlanField | null;
  canUploadFiles: boolean;
  /** The owner: „Sichtbar für“ with these persons and teams. */
  visibility?: { persons: Person[]; teams: Team[] };
  /** Who besides the owner reads a restricted field (the lock's text), for everyone else. */
  fieldAudience?: (field: PlanField) => string | null;
  onSave: (values: FieldFormValues) => void;
  onCancel: () => void;
  onDelete?: () => void;
}

export const FieldView = ({ field, canUploadFiles, visibility, fieldAudience, onSave, onCancel, onDelete }: FieldViewProps) => {
  const { t } = useTranslation(['common', 'fields']);
  const id = useId();
  const editing = field !== null;
  const form = useFieldFormState({
    initialName: field?.name ?? '',
    initialType: field?.type ?? 'longtext',
    initialWidth: field?.width,
    canUploadFiles,
    visibility: visibility && { initial: field?.visibleTo },
  });

  const submit = () => {
    if (!form.valid) return;
    if (editing && form.unchanged) {
      onCancel();
      return;
    }
    onSave(form.values());
  };

  const restrictedText = field && isRestrictedField(field) ? fieldAudience?.(field) ?? t('fields:visibility.badgeOnlyOwner') : null;

  return (
    <PanelView
      tool="setup"
      view={editing ? 'field-edit' : 'field-new'}
      title={t(editing ? 'tools.view.fieldEdit' : 'tools.view.fieldNew')}
      listName={t('tools.setup.name')}
      onCancel={onCancel}
      onSubmit={submit}
      submitLabel={t(editing ? 'tools.view.save' : 'tools.view.add')}
      canSubmit={form.valid}
      onDelete={onDelete}
    >
      <div className="space-y-1">
        <label htmlFor={`${id}-name`} className="block text-xs font-medium text-muted-foreground">{t('tools.view.name')}</label>
        <Input
          id={`${id}-name`}
          value={form.name}
          maxLength={MAX_FIELD_NAME_LENGTH}
          onChange={(event) => form.setName(event.target.value)}
          placeholder={t('fields:form.namePlaceholder')}
          autoComplete="off"
          className="h-8 text-sm [@media(pointer:coarse)]:h-11"
          data-panel-name=""
        />
      </div>
      <fieldset className="space-y-1" data-field-type-picker="">
        <legend className="text-xs font-medium text-muted-foreground">{t('fields:form.type')}</legend>
        <div className="grid grid-cols-3 gap-1">
          {FIELD_TYPES.map((option) => {
            const noUploads = option === 'file' && !canUploadFiles;
            const disabled = editing ? option !== field.type : noUploads;
            return (
              <FieldChoiceOption
                key={option}
                name={`${id}-type`}
                value={option}
                label={t(`fields:types.${option}`)}
                icon={FIELD_TYPE_ICONS[option]}
                checked={form.type === option}
                disabled={disabled}
                title={!editing && noUploads ? t('fields:form.uploadsOff') : undefined}
                onSelect={() => form.setType(option)}
              />
            );
          })}
        </div>
        {editing
          ? <p className="text-xs text-muted-foreground">{t('tools.view.typeFixed')}</p>
          : !canUploadFiles && <p className="text-xs text-muted-foreground">{t('fields:form.uploadsOff')}</p>}
      </fieldset>
      <FieldWidthPicker value={form.width} onChange={form.setWidth} />
      {visibility ? (
        <FieldVisibilityPicker value={form.visibleTo} onChange={form.setVisibleTo} persons={visibility.persons} teams={visibility.teams} />
      ) : (
        <div className="space-y-1" data-visibility-readonly="">
          <p className="text-xs font-medium text-muted-foreground">{t('fields:visibility.legend')}</p>
          <p className="flex items-start gap-1.5 text-sm">
            {restrictedText && <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
            <span>{restrictedText ?? t('fields:visibility.everyone')}</span>
          </p>
          <p className="text-xs text-muted-foreground">{t('tools.view.visibilityOwnerOnly')}</p>
        </div>
      )}
    </PanelView>
  );
};

interface NotesViewProps {
  width?: FieldWidth;
  onSave: (width: FieldWidthChoice) => void;
  onCancel: () => void;
}

/** „Notizen“: built in, only the width on the card changes. */
export const NotesView = ({ width, onSave, onCancel }: NotesViewProps) => {
  const { t } = useTranslation('common');
  const initial = fieldWidthChoice(width);
  const [choice, setChoice] = useState<FieldWidthChoice>(initial);
  return (
    <PanelView
      tool="setup"
      view="notes"
      title={t('tools.view.notes')}
      listName={t('tools.setup.name')}
      onCancel={onCancel}
      onSubmit={() => (choice === initial ? onCancel() : onSave(choice))}
      submitLabel={t('tools.view.save')}
      canSubmit
    >
      <p className="text-sm text-muted-foreground">{t('tools.view.notesHint')}</p>
      <FieldWidthPicker value={choice} onChange={setChoice} />
    </PanelView>
  );
};
