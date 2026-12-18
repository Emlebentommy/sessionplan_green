import { useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import * as RadioGroupPrimitive from '@radix-ui/react-radio-group';
import { Check, Info } from 'lucide-react';
import { Input } from '@/components/primitives/input';
import { Label } from '@/components/primitives/label';
import { getContrastingTextColor } from '@/lib/color-contrast';
import { deriveAccentTokens, isStronglyAdjusted, normalizeHexColor } from '@/lib/theme/deriveAccent';
import { ACCENT_PRESETS } from '@/lib/theme/design';
import { cn } from '@/lib/utils';

const DEFAULT_OPTION = 'default';

interface AccentColorFieldProps {
  label: string;
  description?: string;
  /** `#rrggbb`, or null for the default. */
  value: string | null;
  onChange(value: string | null): void;
  /** Name of the default option, e.g. "Standard der Organisation". */
  defaultLabel: string;
  /** Colour the default option stands for. */
  defaultColor: string;
}

const Swatch = ({ color, selected }: { color: string; selected: boolean }) => (
  <span
    aria-hidden="true"
    className={cn('flex h-8 w-8 items-center justify-center rounded-full border border-black/10 dark:border-white/20', selected && 'selection-outline')}
    style={{ backgroundColor: color, color: getContrastingTextColor(color) }}
  >
    {selected && <Check className="h-4 w-4" />}
  </span>
);

/**
 * Accent colour choice: default, presets (radio group, arrow keys), or any
 * colour via colour picker or hex value. Warns when the colour has to be
 * adapted strongly to reach the contrast minimums.
 */
export function AccentColorField({ label, description, value, onChange, defaultLabel, defaultColor }: AccentColorFieldProps) {
  const { t } = useTranslation('account');
  const labelId = useId();
  const descriptionId = useId();
  const hexId = useId();
  const pickerId = useId();
  const [hexText, setHexText] = useState(value ?? '');
  const [hexError, setHexError] = useState(false);

  useEffect(() => {
    setHexText(value ?? '');
    setHexError(false);
  }, [value]);

  const selectedOption = value === null ? DEFAULT_OPTION : value;
  const derived = value ? deriveAccentTokens(value) : null;
  const adjusted = derived ? isStronglyAdjusted(derived) : false;

  const commitHex = () => {
    const trimmed = hexText.trim();
    if (trimmed === '') {
      setHexError(false);
      if (value !== null) onChange(null);
      return;
    }
    const normalized = normalizeHexColor(trimmed);
    setHexError(!normalized);
    if (normalized && normalized !== value) onChange(normalized);
  };

  return (
    <div className="space-y-3">
      <div className="space-y-0.5">
        <p id={labelId} className="text-sm font-medium">{label}</p>
        {description && <p id={descriptionId} className="text-sm text-muted-foreground">{description}</p>}
      </div>

      <RadioGroupPrimitive.Root
        aria-labelledby={labelId}
        aria-describedby={description ? descriptionId : undefined}
        value={selectedOption}
        onValueChange={(next) => onChange(next === DEFAULT_OPTION ? null : next)}
        className="flex flex-wrap items-center gap-2"
      >
        <RadioGroupPrimitive.Item
          value={DEFAULT_OPTION}
          aria-label={defaultLabel}
          title={defaultLabel}
          className="ui-focus flex items-center gap-2 rounded-full border bg-background py-1 pl-1 pr-3 text-sm hover:bg-accent data-[state=checked]:border-primary"
        >
          <Swatch color={defaultColor} selected={selectedOption === DEFAULT_OPTION} />
          <span>{defaultLabel}</span>
        </RadioGroupPrimitive.Item>
        {ACCENT_PRESETS.map((preset) => (
          <RadioGroupPrimitive.Item
            key={preset.value}
            value={preset.value}
            aria-label={t(`design.accent.colors.${preset.name}`)}
            title={t(`design.accent.colors.${preset.name}`)}
            className="ui-focus color-swatch rounded-full"
          >
            <Swatch color={preset.value} selected={selectedOption === preset.value} />
          </RadioGroupPrimitive.Item>
        ))}
      </RadioGroupPrimitive.Root>

      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={pickerId}>{t('design.accent.pick')}</Label>
          <input
            id={pickerId}
            type="color"
            value={value ?? defaultColor}
            onChange={(event) => onChange(normalizeHexColor(event.target.value))}
            className="ui-focus block h-10 w-14 cursor-pointer rounded-md border bg-background p-1"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={hexId}>{t('design.accent.hex')}</Label>
          <Input
            id={hexId}
            value={hexText}
            placeholder={defaultColor}
            maxLength={7}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => setHexText(event.target.value)}
            onBlur={commitHex}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                commitHex();
              }
            }}
            aria-invalid={hexError || undefined}
            aria-describedby={hexError ? `${hexId}-error` : undefined}
            className="w-32 font-mono"
          />
        </div>
      </div>
      {hexError && <p id={`${hexId}-error`} className="text-sm text-destructive-text">{t('design.accent.invalid')}</p>}
      {adjusted && (
        <p role="status" className="flex items-start gap-2 rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
          <Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          {t('design.accent.adjusted')}
        </p>
      )}
    </div>
  );
}
