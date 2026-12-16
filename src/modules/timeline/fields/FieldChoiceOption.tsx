import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

interface FieldChoiceOptionProps {
  /** Name of the radio group. */
  name: string;
  value: string;
  label: string;
  icon: LucideIcon;
  checked: boolean;
  disabled?: boolean;
  /** Tooltip, e.g. why an option is disabled. */
  title?: string;
  onSelect: () => void;
}

/**
 * One option of a field form's choice grid (type, width): a radio button
 * that looks like a small tile with an icon. The radio itself is visually
 * hidden; arrow keys move between the options of the group as usual.
 * On touch screens it is at least 40 px high.
 */
export const FieldChoiceOption = ({ name, value, label, icon: Icon, checked, disabled = false, title, onSelect }: FieldChoiceOptionProps) => (
  <label
    className={cn(
      'flex cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors',
      // Touch: a target of at least 40 px height.
      '[@media(pointer:coarse)]:min-h-10 [@media(pointer:coarse)]:py-2',
      'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
      checked ? 'border-primary bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:text-foreground',
      disabled && 'cursor-not-allowed opacity-50 hover:text-muted-foreground',
    )}
    title={title}
  >
    <input
      type="radio"
      name={name}
      value={value}
      checked={checked}
      disabled={disabled}
      onChange={onSelect}
      className="sr-only"
    />
    <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
    <span className="truncate">{label}</span>
  </label>
);
