import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { FIELD_WIDTH_CHOICES, type FieldWidthChoice } from '@/lib/plan-fields';
import { FieldChoiceOption } from './FieldChoiceOption';
import { FIELD_WIDTH_ICONS } from './fieldIcons';

interface FieldWidthPickerProps {
  value: FieldWidthChoice;
  onChange: (width: FieldWidthChoice) => void;
}

/**
 * "Breite auf der Karte": automatic, full, half or a third of the card.
 * Used by the field forms (own fields) and the width form of notes/material.
 */
export const FieldWidthPicker = ({ value, onChange }: FieldWidthPickerProps) => {
  const { t } = useTranslation('fields');
  const id = useId();
  return (
    <fieldset className="space-y-1" data-field-width-picker="">
      <legend className="text-xs text-muted-foreground">{t('form.width')}</legend>
      <div className="grid grid-cols-2 gap-1">
        {FIELD_WIDTH_CHOICES.map((option) => (
          <FieldChoiceOption
            key={option}
            name={`${id}-width`}
            value={option}
            label={t(`widths.${option}`)}
            icon={FIELD_WIDTH_ICONS[option]}
            checked={value === option}
            onSelect={() => onChange(option)}
          />
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{t('form.widthHint')}</p>
    </fieldset>
  );
};
