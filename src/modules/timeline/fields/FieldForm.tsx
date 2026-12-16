import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { Input } from '@/components/primitives/input';
import { cn } from '@/lib/utils';
import { FIELD_TYPES, MAX_FIELD_NAME_LENGTH, fieldWidthChoice, type FieldWidthChoice } from '@/lib/plan-fields';
import type { FieldType, FieldWidth } from '@/types/workshop';
import { FIELD_TYPE_ICONS } from './fieldIcons';
import { FieldChoiceOption } from './FieldChoiceOption';
import { FieldWidthPicker } from './FieldWidthPicker';

/**
 * What the form submits. `width` is absent for "Automatisch". New settings of
 * a field (e.g. who may see it) go here too, each with its own fieldset.
 */
export interface FieldFormValues {
  name: string;
  type: FieldType;
  width?: FieldWidth;
}

interface FieldFormProps {
  /** Accessible name of the form, e.g. "Feld hinzufügen". */
  label: string;
  initialName?: string;
  initialType?: FieldType;
  /** Width so far; absent = automatic. */
  initialWidth?: FieldWidth;
  /** Types that may be chosen (renaming offers only compatible ones). */
  types?: readonly FieldType[];
  /** Without uploads on the server a file field could hold nothing: offered but disabled. */
  canUploadFiles: boolean;
  submitLabel: string;
  onSubmit: (values: FieldFormValues) => void;
  onCancel: () => void;
  className?: string;
}

/**
 * Name, type and width of a field (new or changed). Enter saves, Escape
 * cancels; key presses stay in the form, so Enter never saves a dialog
 * around it.
 * Used by: FieldsPanel (sidebar) and the details dialog ("+ Feld für alle Blöcke").
 */
export const FieldForm = ({
  label,
  initialName = '',
  initialType = 'text',
  initialWidth,
  types = FIELD_TYPES,
  canUploadFiles,
  submitLabel,
  onSubmit,
  onCancel,
  className,
}: FieldFormProps) => {
  const { t } = useTranslation('fields');
  const id = useId();
  const [name, setName] = useState(initialName);
  const [type, setType] = useState<FieldType>(initialType);
  const initialWidthChoice = fieldWidthChoice(initialWidth);
  const [width, setWidth] = useState<FieldWidthChoice>(initialWidthChoice);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  const trimmed = name.trim();
  const unchanged = trimmed === initialName.trim() && type === initialType && width === initialWidthChoice;
  const canSubmit = trimmed.length > 0 && !(initialName && unchanged) && (type !== 'file' || canUploadFiles);

  const submit = () => {
    if (canSubmit) onSubmit({ name: trimmed, type, ...(width !== 'auto' && { width }) });
    else if (initialName && unchanged) onCancel();
  };

  return (
    <div
      role="group"
      aria-label={label}
      className={cn('space-y-2 rounded-lg border border-border/60 bg-muted/60 p-2.5', className)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          ref={inputRef}
          id={`${id}-name`}
          value={name}
          maxLength={MAX_FIELD_NAME_LENGTH}
          aria-label={t('form.name')}
          placeholder={t('form.namePlaceholder')}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            e.preventDefault();
            submit();
          }}
          className="h-7 text-sm"
        />
        <Button
          variant="plain"
          size="none"
          type="button"
          onClick={onCancel}
          title={t('actions.cancel')}
          aria-label={t('actions.cancel')}
          className="rounded text-muted-foreground transition-colors hover:bg-muted-foreground/10 hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
      {types.length > 1 && (
        <fieldset className="space-y-1">
          <legend className="text-xs text-muted-foreground">{t('form.type')}</legend>
          <div className="grid grid-cols-2 gap-1">
            {types.map((option) => {
              const disabled = option === 'file' && !canUploadFiles;
              return (
                <FieldChoiceOption
                  key={option}
                  name={`${id}-type`}
                  value={option}
                  label={t(`types.${option}`)}
                  icon={FIELD_TYPE_ICONS[option]}
                  checked={type === option}
                  disabled={disabled}
                  title={disabled ? t('form.uploadsOff') : undefined}
                  onSelect={() => setType(option)}
                />
              );
            })}
          </div>
          {types.includes('file') && !canUploadFiles && (
            <p className="text-xs text-muted-foreground">{t('form.uploadsOff')}</p>
          )}
        </fieldset>
      )}
      <FieldWidthPicker value={width} onChange={setWidth} />
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={submit} disabled={!canSubmit} className="h-7 px-2">
          {submitLabel}
        </Button>
      </div>
    </div>
  );
};
