/**
 * Building blocks of the share dialog: section frame, copyable link field
 * and permission menu (people are shown with `UserAvatar`).
 * Used by: src/modules/planner/ShareDialog.tsx and the other files in this folder.
 */
import { useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown, ClipboardCopy, UserMinus } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/primitives/button';
import { Input } from '@/components/primitives/input';
import { Label } from '@/components/primitives/label';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import { useCopiedState } from '@/hooks/useCopiedState';
import { copyToClipboard } from '@/lib/clipboard';
import type { SharePermission } from '@/lib/api/types';

const SHARE_PERMISSIONS: readonly SharePermission[] = ['view', 'edit'];

interface ShareSectionProps {
  title: string;
  /** Control next to the heading (e.g. the link switch). */
  aside?: ReactNode;
  children: ReactNode;
}

/** One part of the dialog (h3 heading); parts are separated by a rule. */
export function ShareSection({ title, aside, children }: ShareSectionProps) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="space-y-3 border-t pt-5 first:border-t-0 first:pt-0">
      <div className="flex items-center justify-between gap-3">
        <h3 id={headingId} className="text-sm font-semibold">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

interface CopyLinkFieldProps {
  label: string;
  url: string;
  /** Extra buttons in the row (e.g. "Neu erzeugen"). */
  actions?: ReactNode;
}

/** Read-only link with a copy button; the field selects its text on focus. */
export function CopyLinkField({ label, url, actions }: CopyLinkFieldProps) {
  const { t } = useTranslation('share');
  const id = useId();
  const [copied, markCopied, resetCopied] = useCopiedState();
  const handleCopy = async () => {
    if (await copyToClipboard(url)) {
      markCopied();
    } else {
      resetCopied();
      toast.error(t('links.copyFailed'));
    }
  };
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="sr-only">{label}</Label>
      {/* The field keeps a readable width; when the buttons do not fit next to it, they wrap below
          (always on phones). */}
      <div className="flex flex-wrap gap-2" data-copy-link-row="">
        <Input
          id={id}
          readOnly
          value={url}
          onFocus={(event) => event.target.select()}
          className="h-9 min-w-[14rem] flex-1 font-mono text-xs md:text-xs"
        />
        <div className="flex basis-full flex-wrap gap-2 sm:basis-auto sm:shrink-0">
          <Button
            type="button"
            size="sm"
            variant={copied ? 'default' : 'secondary'}
            className="flex-1 gap-2 sm:flex-none"
            onClick={() => void handleCopy()}
          >
            {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />}
            {copied ? t('links.copied') : t('links.copy')}
          </Button>
          {actions}
        </div>
      </div>
      <span className="sr-only" aria-live="polite">{copied ? t('links.copied') : ''}</span>
    </div>
  );
}

interface PermissionMenuProps {
  value: SharePermission;
  onChange(permission: SharePermission): void;
  /** Accessible name of the button; should contain the shown permission. */
  label: string;
  /** Adds "Zugriff entfernen" below the choices. */
  onRemove?(): void;
  disabled?: boolean;
}

/** Button showing a permission ("Kann ansehen ▾") that opens the choices. */
export function PermissionMenu({ value, onChange, label, onRemove, disabled }: PermissionMenuProps) {
  const { t } = useTranslation('share');
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={disabled}>
        <Button type="button" variant="ghost" size="sm" className="shrink-0 gap-1 px-2" aria-label={label}>
          {t(`permission.${value}`)}
          <ChevronDown className="h-3.5 w-3.5 opacity-60" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next as SharePermission)}>
          {SHARE_PERMISSIONS.map((permission) => (
            <DropdownMenuRadioItem key={permission} value={permission} className="items-start">
              <span className="flex flex-col">
                <span>{t(`permission.${permission}`)}</span>
                <span className="text-xs text-muted-foreground">{t(`permission.${permission}Hint`)}</span>
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
        {onRemove && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="gap-2 text-destructive-text focus:text-destructive-text" onSelect={onRemove}>
              <UserMinus className="h-4 w-4" aria-hidden="true" />
              {t('people.remove')}
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
