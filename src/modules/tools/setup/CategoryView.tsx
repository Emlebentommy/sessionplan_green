/**
 * CategoryView — „Neue Kategorie“ / „Kategorie bearbeiten“ (SIDEBAR_SPEC
 * §3.7): name, colour and default duration (new blocks of the category start
 * with it; empty: 15 minutes). Editing a used category says that its blocks
 * keep their durations. An unchanged translated default name stays as
 * stored, so translations never get persisted.
 */
import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/primitives/input';
import { ColorPicker } from '@/components/atoms/ColorPicker';
import { NumberInput } from '@/components/atoms/NumberInput';
import { useEntityFormState } from '@/components/forms/useEntityFormState';
import { DEFAULT_BLOCK_DURATION, DEFAULT_TYPE_COLOR, MAX_DEFAULT_DURATION, MIN_DEFAULT_DURATION } from '@/lib/workshopDefaults';
import { getBlockTypeName, isValidDefaultDuration } from '@/lib/workshopUtils';
import type { BlockType } from '@/types/workshop';
import { PanelView } from '../PanelView';

export interface CategoryValues {
  name: string;
  color: string;
  /** Minutes, or null for none (15). */
  defaultDuration: number | null;
}

interface CategoryViewProps {
  /** The category edited; null for „Neue Kategorie“. */
  category: BlockType | null;
  /** Blocks of the plan (all days) that use it. */
  usage: number;
  onSave: (values: CategoryValues) => void;
  onCancel: () => void;
  onDelete?: () => void;
}

export const CategoryView = ({ category, usage, onSave, onCancel, onDelete }: CategoryViewProps) => {
  const { t } = useTranslation('common');
  const nameId = useId();
  const durationId = useId();
  const editing = category !== null;
  const shownName = category ? getBlockTypeName(category, t) : '';
  const form = useEntityFormState({
    initialName: shownName,
    initialColor: category?.color ?? DEFAULT_TYPE_COLOR,
    durationInput: { initial: category && isValidDefaultDuration(category.defaultDuration) ? category.defaultDuration : null },
  });
  const submitAfterBlurRef = useRef(false);

  const submit = () => {
    if (!form.canSave) return;
    if (editing && !form.isDirtyExceptDuration && form.durationRef.current === form.initialDuration) {
      onCancel();
      return;
    }
    const values = form.values();
    onSave({
      // An unchanged name keeps the stored one (a translated default name stays a default).
      name: category && values.name === shownName ? category.name : values.name,
      color: values.color,
      defaultDuration: form.durationRef.current,
    });
  };

  return (
    <PanelView
      tool="setup"
      view={editing ? 'category-edit' : 'category-new'}
      title={t(editing ? 'tools.view.categoryEdit' : 'tools.view.categoryNew')}
      listName={t('tools.setup.name')}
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
          placeholder={t('tools.view.categoryPlaceholder')}
          autoComplete="off"
          className="h-8 text-sm [@media(pointer:coarse)]:h-11"
          data-panel-name=""
        />
      </div>
      <div className="space-y-1">
        <p className="text-xs font-medium text-muted-foreground">{t('tools.view.color')}</p>
        <ColorPicker value={form.color} onChange={form.setColor} />
      </div>
      <div className="space-y-1">
        <label htmlFor={durationId} className="block text-xs font-medium text-muted-foreground">{t('tools.view.defaultDuration')}</label>
        <div className="flex items-center gap-2">
          <NumberInput
            id={durationId}
            value={form.duration ?? DEFAULT_BLOCK_DURATION}
            onValueChange={form.setDuration}
            onEmpty={() => form.setDuration(null)}
            min={MIN_DEFAULT_DURATION}
            max={MAX_DEFAULT_DURATION}
            aria-describedby={`${durationId}-hint`}
            onKeyDown={(event) => {
              // Enter saves like in the name field, with the minutes the field settles on when it blurs.
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) submitAfterBlurRef.current = true;
            }}
            onBlur={() => {
              if (!submitAfterBlurRef.current) return;
              submitAfterBlurRef.current = false;
              submit();
            }}
            className="h-8 w-20 text-sm [@media(pointer:coarse)]:h-11"
            data-panel-duration=""
          />
          <span className="text-xs text-muted-foreground">{t('tools.view.minutes')}</span>
        </div>
        <p id={`${durationId}-hint`} className="text-xs text-muted-foreground">{t('tools.view.durationHint')}</p>
      </div>
      {editing && usage > 0 && (
        <p className="rounded-md bg-muted/60 p-2 text-xs text-muted-foreground" data-category-usage="">
          {t('tools.view.categoryUsage', { count: usage, name: shownName })}
        </p>
      )}
    </PanelView>
  );
};
