import { forwardRef, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertCircle, Eye, EyeOff, Info } from 'lucide-react';
import { Input } from '@/components/primitives/input';
import { Label } from '@/components/primitives/label';
import { Alert, AlertDescription } from '@/components/primitives/alert';
import { cn } from '@/lib/utils';

interface FormFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  id: string;
  label: string;
  /** Shown below the input and announced with it (aria-describedby, aria-invalid). */
  error?: string;
  /** Help text below the input. */
  hint?: ReactNode;
}

const describedBy = (id: string, error?: string, hint?: ReactNode) =>
  [hint ? `${id}-hint` : null, error ? `${id}-error` : null].filter(Boolean).join(' ') || undefined;

const FieldMessages = ({ id, error, hint }: { id: string; error?: string; hint?: ReactNode }) => (
  <>
    {hint && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
    {error && <p id={`${id}-error`} className="text-sm text-destructive-text">{error}</p>}
  </>
);

/** Labelled text input with hint and error message wired up for screen readers. */
export const FormField = forwardRef<HTMLInputElement, FormFieldProps>(
  ({ id, label, error, hint, className, ...inputProps }, ref) => (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <Input
        ref={ref}
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, error, hint)}
        className={className}
        {...inputProps}
      />
      <FieldMessages id={id} error={error} hint={hint} />
    </div>
  ),
);
FormField.displayName = 'FormField';

/** Password input with a show/hide toggle. */
export const PasswordField = forwardRef<HTMLInputElement, Omit<FormFieldProps, 'type'>>(
  ({ id, label, error, hint, className, ...inputProps }, ref) => {
    const { t } = useTranslation('auth');
    const [visible, setVisible] = useState(false);
    return (
      <div className="space-y-2">
        <Label htmlFor={id}>{label}</Label>
        <div className="relative">
          <Input
            ref={ref}
            id={id}
            type={visible ? 'text' : 'password'}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy(id, error, hint)}
            className={cn('pr-11', className)}
            {...inputProps}
          />
          <button
            type="button"
            onClick={() => setVisible((value) => !value)}
            aria-pressed={visible}
            aria-controls={id}
            aria-label={visible ? t('password.hide') : t('password.show')}
            title={visible ? t('password.hide') : t('password.show')}
            className="ui-focus absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-md text-muted-foreground hover:text-foreground"
          >
            {visible ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
          </button>
        </div>
        <FieldMessages id={id} error={error} hint={hint} />
      </div>
    );
  },
);
PasswordField.displayName = 'PasswordField';

/** Form-level message. `error` is announced immediately (role="alert"). */
export const FormMessage = forwardRef<HTMLDivElement, { tone?: 'error' | 'info'; children: ReactNode; className?: string }>(
  ({ tone = 'error', children, className }, ref) => {
    const Icon = tone === 'error' ? AlertCircle : Info;
    return (
      <Alert
        ref={ref}
        tabIndex={-1}
        variant={tone === 'error' ? 'destructive' : 'default'}
        role={tone === 'error' ? 'alert' : 'status'}
        className={cn('focus:outline-none', tone === 'info' && 'bg-muted/40', className)}
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
        <AlertDescription>{children}</AlertDescription>
      </Alert>
    );
  },
);
FormMessage.displayName = 'FormMessage';
