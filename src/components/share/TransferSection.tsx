/**
 * TransferSection — Hands a session over to another person (owner only):
 * pick the person, confirm, done. The previous owner keeps edit access.
 * Used by: src/modules/planner/ShareDialog.tsx
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowRightLeft, Loader2, X } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import type { UserSearchResult } from '@/lib/api/types';
import { ConfirmDialog } from '@/modules/sidebar/atoms/ConfirmDialog';
import { UserAvatar } from '@/components/atoms/UserAvatar';
import { ShareSection } from './ShareParts';
import { UserSearchField } from './UserSearchField';

interface TransferSectionProps {
  title: string;
  /** Id of the current owner (cannot be picked). */
  ownerId: number | null;
  /** Resolves once the transfer finished (successfully or not). */
  onTransfer(to: UserSearchResult): Promise<unknown>;
}

export function TransferSection({ title, ownerId, onTransfer }: TransferSectionProps) {
  const { t } = useTranslation('share');
  const [expanded, setExpanded] = useState(false);
  const [target, setTarget] = useState<UserSearchResult | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const submitRef = useRef<HTMLButtonElement>(null);
  const unavailable = useMemo(
    () => new Map(ownerId === null ? [] : [[ownerId, t('people.isOwner')]]),
    [ownerId, t],
  );

  // The search field is gone once someone is picked: continue at the button that confirms.
  useEffect(() => {
    if (target) submitRef.current?.focus();
  }, [target]);

  const close = () => {
    setExpanded(false);
    setTarget(null);
  };

  const transfer = async () => {
    if (!target) return;
    setBusy(true);
    try {
      await onTransfer(target);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ShareSection title={t('transfer.title')}>
      <p className="text-sm text-muted-foreground">{t('transfer.description')}</p>
      {!expanded ? (
        <Button type="button" variant="outline" size="sm" className="gap-2" onClick={() => setExpanded(true)}>
          <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />
          {t('transfer.start')}
        </Button>
      ) : target ? (
        <div className="space-y-3 rounded-md border p-3">
          <div className="flex items-center gap-3">
            <UserAvatar user={target} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{target.name}</span>
              <span className="block truncate text-xs text-muted-foreground">{target.email}</span>
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('transfer.otherPerson')}
              title={t('transfer.otherPerson')}
              disabled={busy}
              onClick={() => setTarget(null)}
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={close}>
              {t('cancel')}
            </Button>
            <Button ref={submitRef} type="button" size="sm" className="gap-2" disabled={busy} aria-busy={busy} onClick={() => setConfirmOpen(true)}>
              {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <ArrowRightLeft className="h-4 w-4" aria-hidden="true" />}
              {t('transfer.submit', { name: target.name })}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <UserSearchField
            autoFocus
            label={t('transfer.pick')}
            placeholder={t('search.placeholder')}
            unavailable={unavailable}
            onPick={setTarget}
          />
          <Button type="button" variant="ghost" size="sm" onClick={close}>
            {t('cancel')}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t('transfer.confirm.title', { session: title, name: target?.name ?? '' })}
        description={t('transfer.confirm.description', { name: target?.name ?? '' })}
        confirmLabel={t('transfer.confirm.confirm')}
        cancelLabel={t('cancel')}
        onConfirm={() => void transfer()}
      />
    </ShareSection>
  );
}
