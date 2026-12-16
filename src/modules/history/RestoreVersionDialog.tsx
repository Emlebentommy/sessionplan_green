/**
 * RestoreVersionDialog — „{{label}} wiederherstellen?“: what restoring would
 * change („Was sich ändert“, from the compare endpoint, as the reader may see
 * it), the notes that apply (hidden fields stay, Live Mode runs, unsaved
 * changes get lost) and the restore itself. It stays open while the restore
 * runs and shows why it could not (owner only, simultaneous changes, offline …).
 *
 * Used by the versions tab and the preview page.
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/primitives/alert-dialog';
import { Button } from '@/components/primitives/button';
import { useLocale } from '@/contexts/LocaleContext';
import { compareVersion } from '@/lib/api/history';
import { isApiError } from '@/lib/api/client';
import type { RestoreResult, SavedVersion, VersionCompare } from '@/lib/api/types';
import type { RestoreOutcome } from '@/hooks/useWorkshop';
import { describeChange } from './activityText';
import { ChangeLineView } from './ActivityPanel';
import { historyErrorMessage, writeStateMessage, type HistoryWriteState } from './historyErrors';
import { safeT, versionSentenceLabel, type HistoryT } from './historyFormat';

/** Changes listed before „Alle Änderungen anzeigen“. */
const SUMMARY_CHANGES = 5;

export interface RestoreVersionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  sessionId: string;
  version: SavedVersion;
  /** For „Diese Version kann nur {{owner}} wiederherstellen …“. */
  ownerName: string | null;
  /** Fields hidden from this person: they stay as they are. */
  hiddenFieldCount: number;
  /** A shared Live Mode run is active: everyone watching sees the change. */
  liveRunning: boolean;
  /** Saving state of the plan; `rejected` allows restoring (the unsaved state is given up). */
  writeState: HistoryWriteState;
  /** „Als JSON herunterladen“ for the unsaved state (with `rejected`). */
  onDownloadJson?: () => void;
  restore: () => Promise<RestoreOutcome>;
  onRestored: (result: RestoreResult | null) => void;
  /** The version no longer exists (404). */
  onGone?: () => void;
  /** The write access is gone (403). */
  onForbidden?: () => void;
}

type CompareState = { status: 'loading' } | { status: 'ready'; compare: VersionCompare } | { status: 'error' };

/** Write states that block a restore (a refused save does not: restoring is a way out of it). */
const BLOCKING: HistoryWriteState[] = ['conflict', 'offline', 'failing', 'readOnly', 'busy'];

export function RestoreVersionDialog({
  open,
  onOpenChange,
  sessionId,
  version,
  ownerName,
  hiddenFieldCount,
  liveRunning,
  writeState,
  onDownloadJson,
  restore,
  onRestored,
  onGone,
  onForbidden,
}: RestoreVersionDialogProps) {
  const { t: translate } = useTranslation(['history', 'common', 'fields']);
  // Titles and names are inserted as plain text, never read by i18next.
  const t = useMemo(() => safeT(translate as unknown as HistoryT), [translate]);
  const { dateLocale } = useLocale();
  const [compare, setCompare] = useState<CompareState>({ status: 'loading' });
  const [showAll, setShowAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = versionSentenceLabel(version, dateLocale, t);

  // The summary is loaded each time the dialog opens (the plan may have changed meanwhile).
  useEffect(() => {
    if (!open) return;
    setCompare({ status: 'loading' });
    setShowAll(false);
    setError(null);
    const controller = new AbortController();
    compareVersion(sessionId, version.id, { signal: controller.signal })
      .then((result) => setCompare({ status: 'ready', compare: result }))
      .catch((reason: unknown) => {
        if (controller.signal.aborted) return;
        if (isApiError(reason) && reason.status === 404) onGone?.();
        setCompare({ status: 'error' });
      });
    return () => controller.abort();
    // onGone is a callback of the parent; the summary depends on the version only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sessionId, version.id]);

  const lines = useMemo(() => {
    if (compare.status !== 'ready') return [];
    const changes = showAll ? compare.compare.changes : compare.compare.changes.slice(0, SUMMARY_CHANGES);
    return changes.flatMap((change, index) => describeChange(change, { t, locale: dateLocale }).map((line, part) => ({ line, key: `${index}:${part}` })));
  }, [compare, showAll, t, dateLocale]);

  const ownerOnly = compare.status === 'ready' && !compare.compare.restore.allowed;
  const ownerOnlyText = ownerName ? t('restore.ownerOnly', { owner: ownerName }) : t('restore.ownerOnlyUnknown');
  // While this dialog restores, the planner reports `busy`: that is this restore, not a block.
  const blocked = !busy && BLOCKING.includes(writeState) ? writeStateMessage(writeState, t) : null;
  const noChanges = compare.status === 'ready' && compare.compare.changeCount === 0;

  const run = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const outcome = await restore();
      if (outcome.status === 'restored') {
        onOpenChange(false);
        onRestored(outcome.result);
        return;
      }
      if (outcome.status === 'blocked') {
        setError(writeStateMessage(outcome.reason, t) ?? t('restore.failed'));
      } else if (outcome.status === 'notRestored') {
        setError(t('restore.uncertainFailed'));
      } else {
        const failure = outcome.error;
        if (isApiError(failure) && failure.code === 'visibility_owner_only') setError(ownerOnlyText);
        else {
          if (isApiError(failure) && failure.status === 404) onGone?.();
          if (isApiError(failure) && failure.status === 403) onForbidden?.();
          setError(historyErrorMessage(failure, t, 'restore'));
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <AlertDialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto" data-restore-dialog="">
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">{t('restore.title', { label })}</AlertDialogTitle>
          <AlertDialogDescription>{t('restore.text')}</AlertDialogDescription>
        </AlertDialogHeader>

        <div className="space-y-3 text-sm">
          <section aria-labelledby="restore-changes-title" className="space-y-1.5 rounded-md border p-3">
            <h3 id="restore-changes-title" className="font-medium">{t('restore.changesTitle')}</h3>
            {compare.status === 'loading' && (
              <p role="status" className="flex items-center gap-2 text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                {t('restore.changesLoading')}
              </p>
            )}
            {compare.status === 'error' && <p className="text-muted-foreground">{t('restore.changesUnavailable')}</p>}
            {compare.status === 'ready' && (noChanges ? (
              <p className="text-muted-foreground">{t('restore.noChanges')}</p>
            ) : (
              <>
                <p className="text-muted-foreground">{t('restore.changesCount', { count: compare.compare.changeCount })}</p>
                <ul id="restore-changes-list" className="space-y-0.5">
                  {lines.map(({ line, key }) => (
                    <li key={key}><ChangeLineView line={{ ...line, target: null }} t={t} /></li>
                  ))}
                </ul>
                {!showAll && compare.compare.changes.length > SUMMARY_CHANGES && (
                  <Button
                    type="button"
                    variant="link"
                    size="none"
                    className="h-auto px-1 text-xs"
                    aria-expanded={false}
                    aria-controls="restore-changes-list"
                    onClick={() => setShowAll(true)}
                  >
                    {t('restore.showChanges')}
                  </Button>
                )}
              </>
            ))}
          </section>

          <p className="text-muted-foreground">{t('restore.othersNote')}</p>
          {hiddenFieldCount > 0 && <p className="text-muted-foreground" data-restore-hidden-note="">{t('restore.hiddenFieldsNote')}</p>}
          {liveRunning && <p className="rounded-md bg-warning/10 p-2 text-foreground">{t('restore.liveNote')}</p>}
          {writeState === 'rejected' && (
            <p className="rounded-md bg-warning/10 p-2 text-foreground">
              {t('restore.rejectedNote')}
              {onDownloadJson && (
                <>
                  {' '}
                  <Button type="button" variant="link" size="none" className="h-auto p-0 align-baseline" onClick={onDownloadJson}>
                    {t('restore.downloadJson')}
                  </Button>
                </>
              )}
            </p>
          )}
          {ownerOnly && <p role="alert" className="text-destructive-text">{ownerOnlyText}</p>}
          {!ownerOnly && blocked && <p role="alert" className="text-destructive-text">{blocked}</p>}
          {error && !(ownerOnly && error === ownerOnlyText) && <p role="alert" className="text-destructive-text">{error}</p>}
        </div>

        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t('restore.cancel')}</AlertDialogCancel>
          <Button
            type="button"
            onClick={() => void run()}
            disabled={ownerOnly || !!blocked || noChanges || version.isCurrent === true}
            aria-disabled={busy || undefined}
            aria-busy={busy || undefined}
            className="gap-2"
            data-restore-confirm=""
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {busy ? t('restore.restoring') : t('restore.confirm')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
