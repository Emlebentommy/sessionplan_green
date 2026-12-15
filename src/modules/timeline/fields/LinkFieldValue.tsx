import { useTranslation } from 'react-i18next';
import { ExternalLink, Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { linkText, MAX_LINKS } from '@/lib/plan-fields';
import { isValidHttpUrl } from '@/lib/textFormatting';
import type { LinkValue } from '@/types/workshop';
import { LinkAddPopover } from './LinkAddPopover';

interface LinkFieldValueProps {
  fieldName: string;
  links: LinkValue[];
  /** Without it the links are only shown (read-only, phones). */
  onChange?: (links: LinkValue[]) => void;
  className?: string;
}

/**
 * The links of a field as chips that open in a new tab, with "+" (add) and
 * "×" (remove) while editable. On paper the address follows the label.
 */
export const LinkFieldValue = ({ fieldName, links, onChange, className }: LinkFieldValueProps) => {
  const { t } = useTranslation('fields');
  return (
    <ul className={cn('flex flex-wrap items-center gap-1.5 [@media(pointer:coarse)]:gap-2.5', className)} aria-label={fieldName}>
      {links.map((link, index) => {
        const text = linkText(link);
        return (
          <li key={`${index}-${link.url}`} className="inline-flex min-w-0 max-w-full items-center">
            {isValidHttpUrl(link.url) ? (
              <a
                href={link.url}
                target="_blank"
                rel="noopener noreferrer"
                title={link.url}
                aria-label={t('link.open', { name: text })}
                onClick={(e) => e.stopPropagation()}
                className="ui-focus inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border bg-background/60 px-1.5 py-0.5 text-xs text-primary-text hover:underline"
              >
                <ExternalLink className="h-3 w-3 shrink-0 print:hidden" aria-hidden="true" />
                <span className="truncate">{text}</span>
                {text !== link.url && <span className="hidden print:inline"> ({link.url})</span>}
              </a>
            ) : (
              // Never an href for other schemes (javascript:, data: …), even if one slips through.
              <span className="inline-flex min-w-0 max-w-full items-center rounded-md border px-1.5 py-0.5 text-xs">
                <span className="truncate">{text}</span>
              </span>
            )}
            {onChange && (
              <button
                type="button"
                aria-label={t('link.remove', { name: text })}
                title={t('link.remove', { name: text })}
                onClick={(e) => {
                  e.stopPropagation();
                  onChange(links.filter((_, i) => i !== index));
                }}
                className="ui-focus -ml-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground print:hidden [@media(pointer:coarse)]:ml-0 [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </li>
        );
      })}
      {onChange && links.length < MAX_LINKS && (
        <li className="inline-flex print:hidden">
          <LinkAddPopover fieldName={fieldName} onAdd={(link) => onChange([...links, link])}>
            <button
              type="button"
              aria-label={t('link.addTo', { name: fieldName })}
              title={t('link.addTo', { name: fieldName })}
              onClick={(e) => e.stopPropagation()}
              className="ui-focus inline-flex h-5 w-5 items-center justify-center rounded border border-dashed border-muted-foreground/40 text-muted-foreground hover:border-muted-foreground hover:text-foreground [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9"
            >
              <Plus className="h-3 w-3" aria-hidden="true" />
            </button>
          </LinkAddPopover>
        </li>
      )}
    </ul>
  );
};
