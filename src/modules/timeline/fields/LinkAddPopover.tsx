import { useId, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/primitives/button';
import { Input } from '@/components/primitives/input';
import { Label } from '@/components/primitives/label';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/primitives/popover';
import { MAX_LINK_LABEL_LENGTH, MAX_URL_LENGTH, normalizeUrlInput } from '@/lib/plan-fields';
import type { LinkValue } from '@/types/workshop';

interface LinkAddPopoverProps {
  /** Name of the field the link goes into (heading of the form). */
  fieldName: string;
  onAdd: (link: LinkValue) => void;
  /** The button that opens the form. */
  children: ReactElement;
}

/**
 * Small form for a new link (address and optional label) next to the button
 * that opens it. The address is checked (http/https; `https://` is added when
 * no scheme is typed). Events stay inside: the card under it must not open its
 * details, and Enter must not save the details dialog around it.
 */
export const LinkAddPopover = ({ fieldName, onAdd, children }: LinkAddPopoverProps) => {
  const { t } = useTranslation('fields');
  const id = useId();
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [label, setLabel] = useState('');
  const [invalid, setInvalid] = useState(false);

  const reset = () => {
    setUrl('');
    setLabel('');
    setInvalid(false);
  };

  const submit = () => {
    const normalized = normalizeUrlInput(url);
    if (!normalized) {
      setInvalid(true);
      return;
    }
    const trimmedLabel = label.trim();
    onAdd(trimmedLabel ? { url: normalized, label: trimmedLabel } : { url: normalized });
    reset();
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 space-y-3 p-3"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <form
          className="space-y-3"
          aria-label={t('link.addTo', { name: fieldName })}
          onKeyDown={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            submit();
          }}
        >
          <p className="text-sm font-medium">{t('link.addTo', { name: fieldName })}</p>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-url`}>{t('link.urlLabel')}</Label>
            <Input
              id={`${id}-url`}
              type="url"
              inputMode="url"
              autoFocus
              value={url}
              maxLength={MAX_URL_LENGTH}
              placeholder={t('link.urlPlaceholder')}
              aria-invalid={invalid || undefined}
              aria-describedby={invalid ? `${id}-error` : undefined}
              onChange={(e) => {
                setUrl(e.target.value);
                setInvalid(false);
              }}
            />
            {invalid && (
              <p id={`${id}-error`} role="alert" className="text-xs text-destructive-text">{t('link.invalid')}</p>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-label`}>{t('link.labelLabel')}</Label>
            <Input
              id={`${id}-label`}
              value={label}
              maxLength={MAX_LINK_LABEL_LENGTH}
              onChange={(e) => setLabel(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
              {t('actions.cancel')}
            </Button>
            <Button type="submit" size="sm" disabled={!url.trim()}>
              {t('link.add')}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  );
};
