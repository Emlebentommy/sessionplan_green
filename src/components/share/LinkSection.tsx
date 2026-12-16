/**
 * LinkSection — Switch, link and "Neu erzeugen" for one of the owner's
 * links: the public read link (no login, always the current state), the
 * Ablauf-Link (no login, only the agenda) or edit-by-link (logged-in people
 * become editors). Switching off and making a new link end the old link for
 * good, so both ask first. With `preview` the link can be opened in a new tab
 * to check what others see.
 * Used by: src/modules/planner/ShareDialog.tsx
 */
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { Switch } from '@/components/primitives/switch';
import type { SharingLink, SharingLinkAction, SharingLinkKind } from '@/hooks/useSessionSharing';
import { ConfirmDialog } from '@/modules/sidebar/atoms/ConfirmDialog';
import { CopyLinkField, ShareSection } from './ShareParts';

interface LinkSectionProps {
  kind: SharingLinkKind;
  link: SharingLink;
  onChange(action: SharingLinkAction): void;
  /** An extra hint below the description (e.g. that the public link also exposes the attachments). */
  note?: string;
  /** More hints below `note`; empty entries are left out. */
  notes?: (string | null | undefined)[];
  /** Offers "Vorschau": opens the link in a new tab. */
  preview?: boolean;
}

export function LinkSection({ kind, link, onChange, note, notes = [], preview = false }: LinkSectionProps) {
  const { t } = useTranslation('share');
  const descriptionId = useId();
  const [confirmOpen, setConfirmOpen] = useState(false);
  // Kept while the dialog closes, so its text does not change during the animation.
  const [confirmAction, setConfirmAction] = useState<Exclude<SharingLinkAction, 'enable'>>('disable');
  const prefix = `links.${kind}`;
  const askFirst = (action: Exclude<SharingLinkAction, 'enable'>) => {
    setConfirmAction(action);
    setConfirmOpen(true);
  };

  return (
    <ShareSection
      title={t(`${prefix}.title`)}
      aside={(
        <Switch
          checked={link.enabled}
          disabled={link.pending !== null}
          aria-label={t(`${prefix}.toggle`)}
          aria-describedby={descriptionId}
          onCheckedChange={(checked) => (checked ? onChange('enable') : askFirst('disable'))}
        />
      )}
    >
      <p id={descriptionId} className="text-sm text-muted-foreground">{t(`${prefix}.description`)}</p>
      {[note, ...notes].filter((text): text is string => !!text).map((text) => (
        <p key={text} className="text-xs text-muted-foreground">{text}</p>
      ))}
      {kind === 'edit' && (
        <p className="flex gap-2 rounded-md bg-warning/10 p-3 text-sm text-warning-text">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>{t('links.edit.warning')}</span>
        </p>
      )}
      {link.enabled && !link.url && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {t('links.creating')}
        </p>
      )}
      {link.enabled && link.url && (
        <CopyLinkField
          label={t(`${prefix}.label`)}
          url={link.url}
          actions={(
            <>
              {preview && (
                <Button asChild size="sm" variant="outline" className="flex-1 gap-2 sm:flex-none">
                  <a
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    aria-label={t('links.previewLabel', { title: t(`${prefix}.title`) })}
                  >
                    <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                    {t('links.preview')}
                  </a>
                </Button>
              )}
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="flex-1 gap-2 sm:flex-none"
                disabled={link.pending !== null}
                aria-busy={link.pending === 'regenerate'}
                onClick={() => askFirst('regenerate')}
              >
                <RefreshCw className={link.pending === 'regenerate' ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} aria-hidden="true" />
                {t('links.regenerate')}
              </Button>
            </>
          )}
        />
      )}
      {kind === 'edit' && <p className="text-xs text-muted-foreground">{t('links.edit.keepsAccess')}</p>}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t(`${prefix}.${confirmAction}Confirm.title`)}
        description={t(`${prefix}.${confirmAction}Confirm.description`)}
        confirmLabel={t(`${prefix}.${confirmAction}Confirm.confirm`)}
        cancelLabel={t('cancel')}
        onConfirm={() => onChange(confirmAction)}
      />
    </ShareSection>
  );
}
