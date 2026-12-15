import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { Input } from '@/components/primitives/input';
import { cn } from '@/lib/utils';
import { FIELD_TYPES, MAX_FIELD_NAME_LENGTH } from '@/lib/plan-fields';
import type { FieldType } from '@/types/workshop';
import { FIELD_TYPE_ICONS } from './fieldIcons';

interface FieldFormProps {
  /** Accessible name of the form, e.g. "Feld hinzufügen". */
  label: string;
  initialName?: string;
  initialType?: FieldType;
  /** Types that may be chosen (renaming offers only compatible ones). */
  types?: readonly FieldType[];
  /** Without uploads on the server a file field could hold nothing: offered but disabled. */
  canUploadFiles: boolean;
  submitLabel: string;
  onSubmit: (name: string, type: FieldType) => void;
  onCancel: () => void;
  className?: string;
}

/**
 * Name and type of a field (new or renamed). Enter saves, Escape cancels; key
 * presses stay in the form, so Enter never saves a dialog around it.
 * Used by: FieldsPanel (sidebar) and the details dialog ("+ Feld für alle Blöcke").
 */
export const FieldForm = ({
  label,
  initialName = '',
  initialType = 'text',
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
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  const trimmed = name.trim();
  const unchanged = trimmed === initialName.trim() && type === initialType;
  const canSubmit = trimmed.length > 0 && !(initialName && unchanged) && (type !== 'file' || canUploadFiles);

  const submit = () => {
    if (canSubmit) onSubmit(trimmed, type);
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
              const Icon = FIELD_TYPE_ICONS[option];
              const disabled = option === 'file' && !canUploadFiles;
              return (
                <label
                  key={option}
                  className={cn(
                    'flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors',
                    'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
                    type === option ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:text-foreground',
                    disabled && 'cursor-not-allowed opacity-50 hover:text-muted-foreground',
                  )}
                  title={disabled ? t('form.uploadsOff') : undefined}
                >
                  <input
                    type="radio"
                    name={`${id}-type`}
                    value={option}
                    checked={type === option}
                    disabled={disabled}
                    onChange={() => setType(option)}
                    className="sr-only"
                  />
                  <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{t(`types.${option}`)}</span>
                </label>
              );
            })}
          </div>
          {types.includes('file') && !canUploadFiles && (
            <p className="text-xs text-muted-foreground">{t('form.uploadsOff')}</p>
          )}
        </fieldset>
      )}
      <div className="flex justify-end">
        <Button type="button" size="sm" onClick={submit} disabled={!canSubmit} className="h-7 px-2">
          {submitLabel}
        </Button>
      </div>
    </div>
  );
};
