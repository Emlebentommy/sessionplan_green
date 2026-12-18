/**
 * Building blocks shared by the settings tabs: section and card frames,
 * option groups (radio cards), switch rows and a copyable link field.
 */
import { useId, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import * as RadioGroupPrimitive from '@radix-ui/react-radio-group';
import { Check, ClipboardCopy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/primitives/button';
import { Input } from '@/components/primitives/input';
import { Label } from '@/components/primitives/label';
import { Switch } from '@/components/primitives/switch';
import { useCopiedState } from '@/hooks/useCopiedState';
import { copyToClipboard } from '@/lib/clipboard';
import { cn } from '@/lib/utils';

interface SettingsSectionProps {
  title: string;
  description?: ReactNode;
  /** Buttons next to the heading (e.g. "Person anlegen"). */
  actions?: ReactNode;
  children: ReactNode;
}

/** One settings tab: heading (h2), short description, content. */
export function SettingsSection({ title, description, actions, children }: SettingsSectionProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <h2 id={headingId} className="text-xl font-semibold">{title}</h2>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

interface SettingsCardProps {
  title?: string;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
  /** Makes the heading focusable by script (e.g. after the last entry of the card was removed). */
  headingRef?: Ref<HTMLHeadingElement>;
}

/** A group of related settings inside a tab (h3). */
export function SettingsCard({ title, description, children, className, headingRef }: SettingsCardProps) {
  const headingId = useId();
  return (
    <div
      role={title ? 'group' : undefined}
      aria-labelledby={title ? headingId : undefined}
      className={cn('rounded-lg border bg-card p-4 shadow-sm sm:p-6', className)}
    >
      {(title || description) && (
        <div className="mb-4 space-y-1">
          {title && (
            <h3
              id={headingId}
              ref={headingRef}
              tabIndex={headingRef ? -1 : undefined}
              className="ui-focus rounded-sm text-base font-semibold"
            >
              {title}
            </h3>
          )}
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
        </div>
      )}
      {children}
    </div>
  );
}

export interface OptionItem<T extends string> {
  value: T;
  label: string;
  description?: string;
  /** Visual sample shown above the label (icon, swatch, "Aa" …). Decorative. */
  preview?: ReactNode;
  disabled?: boolean;
}

interface OptionGroupProps<T extends string> {
  label: string;
  description?: string;
  value: T | null;
  options: readonly OptionItem<T>[];
  onChange(value: T): void;
  /** Hide the visible label (still announced). */
  hideLabel?: boolean;
  className?: string;
}

/** Single choice as selectable cards; arrow keys move between options (radio group). */
export function OptionGroup<T extends string>({ label, description, value, options, onChange, hideLabel, className }: OptionGroupProps<T>) {
  const labelId = useId();
  const descriptionId = useId();
  return (
    <div className={cn('space-y-2', className)}>
      <div className={cn('space-y-0.5', hideLabel && 'sr-only')}>
        <p id={labelId} className="text-sm font-medium">{label}</p>
        {description && <p id={descriptionId} className="text-sm text-muted-foreground">{description}</p>}
      </div>
      <RadioGroupPrimitive.Root
        aria-labelledby={labelId}
        aria-describedby={description ? descriptionId : undefined}
        value={value ?? ''}
        onValueChange={(next) => onChange(next as T)}
        className={cn(
          'grid gap-2',
          // Options with a description need room for a few words per line.
          options.some((option) => option.description)
            ? 'grid-cols-[repeat(auto-fill,minmax(12rem,1fr))]'
            : 'grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))]',
        )}
      >
        {options.map((option) => (
          <RadioGroupPrimitive.Item
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            className={cn(
              'ui-focus relative flex min-h-11 flex-col items-center justify-center gap-1.5 rounded-md border bg-background px-3 py-2 text-center text-sm transition-colors',
              'hover:bg-accent disabled:cursor-not-allowed disabled:opacity-50',
              'data-[state=checked]:border-primary data-[state=checked]:bg-primary/10 data-[state=checked]:font-medium',
            )}
          >
            {option.preview && <span aria-hidden="true" className="flex items-center justify-center">{option.preview}</span>}
            <span>{option.label}</span>
            {option.description && <span className="text-xs font-normal text-muted-foreground">{option.description}</span>}
            <RadioGroupPrimitive.Indicator className="absolute right-1.5 top-1.5 text-primary-text">
              <Check className="h-3.5 w-3.5" aria-hidden="true" />
            </RadioGroupPrimitive.Indicator>
          </RadioGroupPrimitive.Item>
        ))}
      </RadioGroupPrimitive.Root>
    </div>
  );
}

interface SwitchRowProps {
  id: string;
  label: string;
  description?: string;
  checked: boolean;
  onCheckedChange(checked: boolean): void;
  disabled?: boolean;
}

/** Label and description on the left, switch on the right. */
export function SwitchRow({ id, label, description, checked, onCheckedChange, disabled }: SwitchRowProps) {
  return (
    <div className="flex items-start justify-between gap-4 py-3">
      <div className="min-w-0 space-y-0.5">
        <Label htmlFor={id} className="cursor-pointer">{label}</Label>
        {description && <p id={`${id}-description`} className="text-sm text-muted-foreground">{description}</p>}
      </div>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onCheckedChange}
        disabled={disabled}
        aria-describedby={description ? `${id}-description` : undefined}
        className="mt-0.5 shrink-0"
      />
    </div>
  );
}

interface CopyFieldProps {
  id: string;
  label: string;
  value: string;
  hint?: ReactNode;
}

/** Read-only field with a copy button, for links people pass on. */
export function CopyField({ id, label, value, hint }: CopyFieldProps) {
  const { t } = useTranslation('account');
  const [copied, markCopied] = useCopiedState();
  const handleCopy = async () => {
    if (await copyToClipboard(value)) markCopied();
    else toast.error(t('common.copyFailed'));
  };
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          id={id}
          readOnly
          value={value}
          onFocus={(event) => event.target.select()}
          aria-describedby={hint ? `${id}-hint` : undefined}
          className="font-mono text-xs"
        />
        <Button type="button" variant={copied ? 'default' : 'secondary'} onClick={() => void handleCopy()} className="shrink-0">
          {copied ? <Check aria-hidden="true" /> : <ClipboardCopy aria-hidden="true" />}
          {copied ? t('common.copied') : t('common.copy')}
        </Button>
      </div>
      {hint && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
      <span className="sr-only" aria-live="polite">{copied ? t('common.copied') : ''}</span>
    </div>
  );
}
