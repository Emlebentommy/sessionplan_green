/**
 * VersionsPanel — the „Versionen“ tab of the history sheet: capture the
 * current state („Version festhalten“, with an optional name), and the saved
 * versions newest first, each with its kind, who and when, its size, a
 * preview link, restore and – as the server allows (`can`) – rename, keep
 * and delete.
 */
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { Loader2, MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { Input } from '@/components/primitives/input';
import { Label } from '@/components/primitives/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/primitives/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';
import { UserAvatar } from '@/components/atoms/UserAvatar';
import { ConfirmDialog } from '@/modules/sidebar/atoms/ConfirmDialog';
import { isApiError } from '@/lib/api/client';
import type { SavedVersion, VersionKind } from '@/lib/api/types';
import { versionPreviewPath } from '@/lib/routes';
import { cn } from '@/lib/utils';
import type { FlushResult } from '@/hooks/useWorkshopServerSync';
import { LoadFailed, StatusLine } from './ActivityPanel';
import { historyErrorMessage, writeStateMessage, type HistoryWriteState } from './historyErrors';
import {
  actorVia,
  formatShortDateTime,
  formatVersionStats,
  versionLabel,
  versionSentenceLabel,
  versionTitleLabel,
  type HistoryT,
  type UnitsT,
} from './historyFormat';
import type { SessionHistory } from './useSessionHistory';

/** Longest version name (the server's limit). */
export const VERSION_NAME_MAX = 100;

const KIND_BADGE: Record<VersionKind, string> = {
  manual: 'border-primary/30 bg-primary/10 text-primary-text',
  auto: 'border-border bg-muted text-muted-foreground',
  before_restore: 'border-warning/40 bg-warning/10 text-warning-text',
  before_ai: 'border-warning/40 bg-warning/10 text-warning-text',
};

/** Write states that block capturing. */
const CAPTURE_BLOCKING: HistoryWriteState[] = ['conflict', 'rejected', 'offline', 'failing', 'readOnly', 'busy'];
/** Write states that block restoring (a refused save does not). */
const RESTORE_BLOCKING: HistoryWriteState[] = ['conflict', 'offline', 'failing', 'readOnly', 'busy'];

export interface VersionsPanelProps {
  history: SessionHistory;
  sessionId: string;
  t: HistoryT;
  locale: string;
  now: number;
  writeState: HistoryWriteState;
  /** Row to focus when shown (coming back from a preview, a line of the activity log). */
  focusVersionId: number | null;
  onFocusVersionDone: () => void;
  flushPendingSave: () => Promise<FlushResult>;
  /** Opens the restore dialog for a version. */
  onRestore: (version: SavedVersion) => void;
}

const headingId = (versionId: number) => `version-heading-${versionId}`;

const focusVersionHeading = (versionId: number): boolean => {
  const heading = document.getElementById(headingId(versionId));
  if (!heading) return false;
  heading.focus({ preventScroll: true });
  heading.scrollIntoView?.({ block: 'nearest' });
  return true;
};

/** Rename (manual versions) or keep for good (automatic ones), with an optional name. */
const VersionNameDialog = ({
  mode,
  version,
  t,
  onOpenChange,
  onSubmit,
}: {
  mode: 'rename' | 'keep';
  version: SavedVersion | null;
  t: HistoryT;
  onOpenChange: (open: boolean) => void;
  onSubmit: (version: SavedVersion, name: string | null) => Promise<string | null>;
}) => {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputId = useId();
  useEffect(() => {
    if (version) {
      setName(mode === 'rename' ? version.name ?? '' : '');
      setError(null);
    }
  }, [version, mode]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!version || busy) return;
    if ([...name.trim()].length > VERSION_NAME_MAX) {
      setError(t('versions.nameTooLong', { max: VERSION_NAME_MAX }));
      return;
    }
    setBusy(true);
    const failure = await onSubmit(version, name.trim() || null);
    setBusy(false);
    if (failure) setError(failure);
    else onOpenChange(false);
  };

  return (
    <Dialog open={version !== null} onOpenChange={(open) => !busy && onOpenChange(open)}>
      <DialogContent className="max-w-md">
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{t(mode === 'rename' ? 'versions.renameTitle' : 'versions.keepTitle')}</DialogTitle>
            <DialogDescription>{t(mode === 'rename' ? 'versions.renameHint' : 'versions.keepHint')}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor={inputId}>{t('versions.nameLabel')}</Label>
            <Input
              id={inputId}
              value={name}
              maxLength={VERSION_NAME_MAX}
              placeholder={t('versions.namePlaceholder')}
              onChange={(event) => setName(event.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${inputId}-error` : undefined}
            />
            {error && <p id={`${inputId}-error`} role="alert" className="text-sm text-destructive-text">{error}</p>}
          </div>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>{t('versions.cancel')}</Button>
            <Button type="submit" disabled={busy} className="gap-2">
              {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {t(mode === 'rename' ? 'versions.save' : 'versions.keepConfirm')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

interface VersionItemProps {
  version: SavedVersion;
  sessionId: string;
  t: HistoryT;
  units: UnitsT;
  locale: string;
  now: number;
  restoreBlocked: string | null;
  onRestore: () => void;
  onRename: () => void;
  onKeep: () => void;
  onDelete: () => void;
}

const VersionItem = ({ version, sessionId, t, units, locale, now, restoreBlocked, onRestore, onRename, onKeep, onDelete }: VersionItemProps) => {
  const label = versionLabel(version, locale, t);
  const currentHintId = `version-current-${version.id}`;
  const via = actorVia(version, t);
  const canRename = version.can.rename && version.kind === 'manual';
  const canKeep = version.can.keep && version.kind !== 'manual';
  const hasMenu = canRename || canKeep || version.can.delete;
  const isCurrent = version.isCurrent === true;

  return (
    <li className="space-y-1 rounded-lg border p-3" data-version-id={version.id}>
      <div className="flex items-start justify-between gap-2">
        <h3 id={headingId(version.id)} tabIndex={-1} className="ui-focus min-w-0 break-words rounded-sm text-sm font-medium">{label}</h3>
        <div className="flex shrink-0 flex-wrap justify-end gap-1">
          {isCurrent && (
            <span className="rounded-full border px-2 py-0.5 text-xs text-muted-foreground">{t('versions.current')}</span>
          )}
          <span className={cn('rounded-full border px-2 py-0.5 text-xs font-medium', KIND_BADGE[version.kind] ?? KIND_BADGE.auto)}>
            {t(`versions.kind.${version.kind}`)}
          </span>
        </div>
      </div>
      <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
        {version.kind === 'auto' ? (
          t('versions.contentAt', { date: formatShortDateTime(version.contentAt, now, locale, t) })
        ) : (
          <>
            {version.createdBy && <UserAvatar user={version.createdBy} size="xs" />}
            {version.createdBy && <span>{version.createdBy.name}</span>}
            {version.createdBy && <span aria-hidden="true">·</span>}
            <time dateTime={version.createdAt}>{formatShortDateTime(version.createdAt, now, locale, t)}</time>
            {via && <span>· {via}</span>}
          </>
        )}
      </p>
      {version.kind === 'before_restore' && (
        <p className="text-xs text-muted-foreground">
          {t('versions.beforeRestoreOf', { label: versionSentenceLabel(version.restoredFrom, locale, t) })}
        </p>
      )}
      {version.kind === 'before_ai' && <p className="text-xs text-muted-foreground">{t('versions.beforeAiHint')}</p>}
      <p className="text-xs text-muted-foreground">{formatVersionStats(version.stats, t, units)}</p>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button asChild variant="outline" size="sm">
          <Link to={versionPreviewPath(sessionId, version.id)} aria-label={t('versions.previewLabel', { label })} data-version-preview="">
            {t('versions.preview')}
          </Link>
        </Button>
        {version.can.restore && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRestore}
            disabled={isCurrent || !!restoreBlocked}
            aria-label={t('versions.restoreLabel', { label })}
            aria-describedby={isCurrent ? currentHintId : undefined}
            title={isCurrent ? t('versions.isCurrent') : restoreBlocked ?? undefined}
            data-version-restore=""
          >
            {t('versions.restore')}
          </Button>
        )}
        {isCurrent && <span id={currentHintId} className="sr-only">{t('versions.isCurrent')}</span>}
        {hasMenu && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="icon-sm" aria-label={t('versions.actions', { label })} className="ml-auto">
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canRename && <DropdownMenuItem onSelect={onRename}>{t('versions.rename')}</DropdownMenuItem>}
              {canKeep && <DropdownMenuItem onSelect={onKeep}>{t('versions.keep')}</DropdownMenuItem>}
              {version.can.delete && (
                <DropdownMenuItem onSelect={onDelete} className="text-destructive-text focus:text-destructive-text">
                  {t('versions.delete')}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </li>
  );
};

export function VersionsPanel({
  history,
  sessionId,
  t,
  locale,
  now,
  writeState,
  focusVersionId,
  onFocusVersionDone,
  flushPendingSave,
  onRestore,
}: VersionsPanelProps) {
  const { versions } = history;
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [nameDialog, setNameDialog] = useState<{ mode: 'rename' | 'keep'; version: SavedVersion } | null>(null);
  const [deleting, setDeleting] = useState<SavedVersion | null>(null);
  const units: UnitsT = (key, options) => t(`common:${key}`, options);

  const captureBlocked = CAPTURE_BLOCKING.includes(writeState) ? writeStateMessage(writeState, t) : null;
  const restoreBlocked = RESTORE_BLOCKING.includes(writeState) ? writeStateMessage(writeState, t) : null;

  // Coming back from a preview (or a line of the activity log): that row gets the focus once it is there.
  useEffect(() => {
    if (focusVersionId === null || versions.status !== 'ready') return;
    if (focusVersionHeading(focusVersionId) || versions.versions.every((version) => version.id !== focusVersionId)) {
      onFocusVersionDone();
    }
  }, [focusVersionId, versions.status, versions.versions, onFocusVersionDone]);

  const create = async (event: FormEvent) => {
    event.preventDefault();
    if (creating || captureBlocked) return;
    const trimmed = name.trim();
    if ([...trimmed].length > VERSION_NAME_MAX) {
      setCreateError(t('versions.nameTooLong', { max: VERSION_NAME_MAX }));
      return;
    }
    setCreating(true);
    setCreateError(null);
    try {
      // A version holds the saved state: pending edits are saved first.
      const flushed = await flushPendingSave();
      if (flushed !== 'clean') {
        setCreateError(writeStateMessage(flushed, t) ?? t('errors.generic'));
        return;
      }
      const version = await history.createVersion(trimmed || null);
      setName('');
      toast.success(trimmed ? t('versions.createdNamed', { name: trimmed }) : t('versions.created'));
      requestAnimationFrame(() => focusVersionHeading(version.id));
    } catch (error) {
      setCreateError(historyErrorMessage(error, t));
      inputRef.current?.focus();
    } finally {
      setCreating(false);
    }
  };

  const submitName = async (version: SavedVersion, value: string | null): Promise<string | null> => {
    try {
      if (nameDialog?.mode === 'keep') {
        await history.keepVersion(version, value);
        toast.success(t('versions.kept'));
      } else {
        await history.renameVersion(version, value);
        toast.success(t('versions.renamed'));
      }
      requestAnimationFrame(() => focusVersionHeading(version.id));
      return null;
    } catch (error) {
      if (isApiError(error) && error.status === 404) history.forgetVersion(version.id);
      return historyErrorMessage(error, t);
    }
  };

  const confirmDelete = async () => {
    const version = deleting;
    if (!version) return;
    const list = versions.versions;
    const index = list.findIndex((entry) => entry.id === version.id);
    const neighbour = list[index + 1] ?? list[index - 1] ?? null;
    try {
      await history.deleteVersion(version);
      toast.success(t('versions.deleted'));
      requestAnimationFrame(() => {
        if (!neighbour || !focusVersionHeading(neighbour.id)) inputRef.current?.focus();
      });
    } catch (error) {
      if (isApiError(error) && error.status === 404) history.forgetVersion(version.id);
      toast.error(historyErrorMessage(error, t));
    }
  };

  return (
    <div className="space-y-4 pb-4 pt-2">
      <form onSubmit={(event) => void create(event)} className="space-y-2 rounded-lg border bg-muted/30 p-3" aria-labelledby={`${inputId}-title`}>
        <h3 id={`${inputId}-title`} className="text-sm font-semibold">{t('versions.createTitle')}</h3>
        <p className="text-xs text-muted-foreground">{t('versions.createHint')}</p>
        <div className="space-y-1.5">
          <Label htmlFor={inputId}>{t('versions.nameLabel')}</Label>
          <Input
            ref={inputRef}
            id={inputId}
            value={name}
            maxLength={VERSION_NAME_MAX}
            placeholder={t('versions.namePlaceholder')}
            onChange={(event) => setName(event.target.value)}
            aria-invalid={createError ? true : undefined}
            aria-describedby={createError ? `${inputId}-error` : captureBlocked ? `${inputId}-blocked` : undefined}
            data-version-name=""
          />
        </div>
        {captureBlocked && <p id={`${inputId}-blocked`} className="text-xs text-warning-text">{captureBlocked}</p>}
        {createError && <p id={`${inputId}-error`} role="alert" className="text-xs text-destructive-text">{createError}</p>}
        <Button type="submit" size="sm" disabled={creating || !!captureBlocked} aria-busy={creating || undefined} className="gap-2" data-version-create="">
          {creating && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
          {creating ? t('versions.creating') : t('versions.create')}
        </Button>
      </form>

      {(versions.status === 'idle' || versions.status === 'loading') && <StatusLine>{t('versions.loading')}</StatusLine>}
      {versions.status === 'error' && (
        <LoadFailed message={t('versions.loadFailed')} retryLabel={t('activity.retry')} onRetry={history.retryVersions} />
      )}
      {versions.status === 'forbidden' && <p role="alert" className="text-sm text-destructive-text">{t('errors.forbidden')}</p>}
      {versions.status === 'ready' && versions.versions.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('versions.empty')}</p>
      )}
      {versions.status === 'ready' && versions.versions.length > 0 && (
        <ul aria-label={t('versions.listLabel')} aria-busy={versions.loadingMore || undefined} className="space-y-2">
          {versions.versions.map((version) => (
            <VersionItem
              key={version.id}
              version={version}
              sessionId={sessionId}
              t={t}
              units={units}
              locale={locale}
              now={now}
              restoreBlocked={restoreBlocked}
              onRestore={() => onRestore(version)}
              onRename={() => setNameDialog({ mode: 'rename', version })}
              onKeep={() => setNameDialog({ mode: 'keep', version })}
              onDelete={() => setDeleting(version)}
            />
          ))}
        </ul>
      )}
      {versions.status === 'ready' && versions.loadingMore && <StatusLine>{t('versions.loadingMore')}</StatusLine>}
      {versions.status === 'ready' && versions.hasMore && !versions.loadingMore && (
        <Button type="button" variant="outline" size="sm" className="w-full" onClick={() => void history.loadMoreVersions()}>
          {t('versions.loadMore')}
        </Button>
      )}
      <p className="text-xs text-muted-foreground">{t('versions.thinningNote')}</p>

      <VersionNameDialog
        mode={nameDialog?.mode ?? 'rename'}
        version={nameDialog?.version ?? null}
        t={t}
        onOpenChange={(open) => !open && setNameDialog(null)}
        onSubmit={submitName}
      />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={deleting ? t('versions.deleteTitle', { label: versionTitleLabel(deleting, locale, t) }) : ''}
        description={t('versions.deleteText')}
        confirmLabel={t('versions.deleteConfirm')}
        cancelLabel={t('versions.cancel')}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
