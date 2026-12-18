import { Button } from '@/components/primitives/button';
import { useRef } from 'react';
import { Pen, Plus, Check } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { getContrastingTextColor } from '@/lib/color-contrast';
import { findPresetColor, PRESET_COLORS } from '@/lib/colorPresets';

interface ColorPickerProps {
  /** The selected colour (`#rrggbb`); null selects none of the swatches (see `defaultSwatch`). */
  value: string | null;
  onChange: (color: string) => void;
  /**
   * Adds a first option for "no own colour" (e.g. the default colour of a
   * group), shown in `color` with `label`. It is selected while `value` is
   * null and calls `onSelect` when chosen.
   */
  defaultSwatch?: { color: string; label: string; onSelect: () => void };
  /** Accessible name of the swatch group; defaults to "Farbe". */
  label?: string;
  className?: string;
}

/** Preset swatches plus a custom colour (native colour input). */
export const ColorPicker = ({ value, onChange, defaultSwatch, label, className }: ColorPickerProps) => {
  const { t } = useTranslation('common');
  const inputRef = useRef<HTMLInputElement>(null);
  const activePreset = findPresetColor(value);
  const isCustom = value !== null && !activePreset;

  return (
    <div
      className={cn('flex flex-wrap items-center gap-2 p-1 px-2 pb-2', className)}
      role="group"
      aria-label={label ?? t('sidebar.color')}
    >
      {defaultSwatch && (
        <Button variant="plain" size="none"
          type="button"
          onClick={defaultSwatch.onSelect}
          className={cn(
            'h-6 rounded-full pl-1 pr-2 flex items-center gap-1.5 text-xs border border-border transition-colors',
            value === null
              ? 'selection-outline'
              : 'hover:outline hover:outline-2 hover:outline-offset-2 hover:outline-muted-foreground',
          )}
          aria-pressed={value === null}
        >
          <span
            aria-hidden
            className="h-4 w-4 rounded-full flex items-center justify-center"
            style={{ backgroundColor: defaultSwatch.color, color: getContrastingTextColor(defaultSwatch.color) }}
          >
            {value === null && <Check className="h-3 w-3" />}
          </span>
          {defaultSwatch.label}
        </Button>
      )}
      {PRESET_COLORS.map((preset) => {
        const selected = preset === activePreset;
        const name = t(`colors.${preset.key}`);
        return (
          <Button variant="plain" size="none"
            key={preset.value}
            type="button"
            onClick={() => onChange(preset.value)}
            className={cn(
              'color-swatch w-6 h-6 rounded-full transition-colors relative flex items-center justify-center',
              selected
                ? 'selection-outline'
                : 'hover:outline hover:outline-2 hover:outline-offset-2 hover:outline-muted-foreground'
            )}
            style={{ backgroundColor: preset.value, color: getContrastingTextColor(preset.value) }}
            title={name}
            aria-label={name}
            aria-pressed={selected}
          >
            {selected && <Check className="h-3.5 w-3.5" />}
          </Button>
        );
      })}
      <Button variant="plain" size="none"
        type="button"
        onClick={() => inputRef.current?.click()}
        className={cn(
          'color-swatch w-6 h-6 rounded-full flex items-center justify-center transition-colors',
          isCustom
            ? 'selection-outline'
            : 'border-2 border-dashed border-muted-foreground/40 hover:border-primary hover:bg-muted/50'
        )}
        style={isCustom ? { backgroundColor: value, color: getContrastingTextColor(value) } : undefined}
        title={isCustom ? value : t('sidebar.customColor')}
        aria-label={t('sidebar.customColor')}
        aria-pressed={isCustom}
      >
        {isCustom ? (
          <Pen className="h-3 w-3" />
        ) : (
          <Plus className="h-3 w-3 text-muted-foreground" />
        )}
      </Button>
      <input
        ref={inputRef}
        type="color"
        value={value ?? defaultSwatch?.color ?? '#000000'}
        onChange={(e) => onChange(e.target.value)}
        className="hidden"
        aria-hidden="true"
        tabIndex={-1}
      />
    </div>
  );
};
