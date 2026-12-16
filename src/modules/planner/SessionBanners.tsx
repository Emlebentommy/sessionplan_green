/**
 * SessionBanners — status banners of the planner: sync problems of a stored
 * session and the note of a read-only view (also used by the Ablauf view,
 * with its own banner for a link that was turned off while open).
 *
 * All banners share the same chrome (position, padding, print
 * behaviour). WorkshopPlanner renders the sync banners in the sticky planner
 * chrome; the read-only note sits below it, scrolls away with the page and can
 * be dismissed (see ReadOnlyNotice). Only the tone (info/warning/error) and the
 * layout of message and actions differ.
 */
import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AlertTriangle, Info, Loader2, X } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { ConfirmDialog } from '@/modules/sidebar/atoms/ConfirmDialog';

type BannerTone = 'info' | 'warning' | 'error';

const toneClasses: Record<BannerTone, string> = {
  info: 'border border-primary/20 bg-primary/10',
  warning: 'bg-warning/10',
  error: 'border border-destructive/20 bg-destructive/10',
};

const toneTitleClasses: Record<BannerTone, string> = {
  info: 'text-primary-text',
  warning: 'text-warning-text',
  error: 'text-destructive-text',
};

const toneIconClasses: Record<BannerTone, string> = {
  info: 'text-primary-text',
  warning: 'text-warning-text',
  error: 'text-destructive-text',
};

const toneIcons: Record<BannerTone, typeof Info> = {
  info: Info,
  warning: AlertTriangle,
  error: AlertTriangle,
};

interface BannerShellProps {
  tone: BannerTone;
  /** Render with role="alert" so screen readers announce the banner. */
  alert?: boolean;
  className?: string;
  children: ReactNode;
}

/** Shared outer chrome for all planner banners. */
const BannerShell = ({ tone, alert = false, className, children }: BannerShellProps) => (
  <div
    role={alert ? 'alert' : undefined}
    className={`mx-4 mt-2 mb-1 rounded-lg fade-in backdrop-blur px-4 py-3 text-sm print:hidden ${toneClasses[tone]}${className ? ` ${className}` : ''}`}
  >
    {children}
  </div>
);

/** Icon + emphasised title + hint text, shared by the info and warning banners. */
const BannerMessage = ({ tone, title, hint }: { tone: BannerTone; title: string; hint: string }) => {
  const Icon = toneIcons[tone];
  return (
    <p className="font-medium flex items-start gap-2">
      <Icon className={`mt-0.5 size-4 shrink-0 ${toneIconClasses[tone]}`} />
      <span>
        <span className={toneTitleClasses[tone]}>{title}</span>
        {' '}
        {hint}
      </span>
    </p>
  );
};

/** Banner action that creates a copy: shows progress and cannot be pressed twice. */
const SaveCopyButton = ({ label, onClick, busy }: { label: string; onClick: () => void; busy: boolean }) => (
  <Button type="button" variant="outline" size="sm" onClick={onClick} disabled={busy} className="shrink-0 gap-2">
    {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
    {label}
  </Button>
);

interface SaveCopyProps {
  onSaveCopy: () => void;
  /** A copy is being created. */
  isSavingCopy: boolean;
}

/**
 * IncomingUpdateBanner — the session changed elsewhere while local edits
 * were not saved yet (or unsaved edits from an earlier visit no longer fit).
 * Offers the newest version or keeping the local one as a copy.
 */
interface IncomingUpdateBannerProps extends SaveCopyProps {
  onAccept: () => void;
  /** The local edits were restored from an earlier visit. */
  restored?: boolean;
  /**
   * The incoming state comes from a restore of a saved version: its own title,
   * hint („Anna hat Version „X“ wiederhergestellt …“) and accept label.
   */
  restoreText?: { title: string; hint: string; accept: string } | null;
}

export const IncomingUpdateBanner = ({ onAccept, onSaveCopy, isSavingCopy, restored = false, restoreText = null }: IncomingUpdateBannerProps) => {
  const { t } = useTranslation('common');

  return (
    <BannerShell tone="info" alert className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <BannerMessage
        tone="info"
        title={restoreText?.title ?? t('planner.incomingUpdateBanner')}
        hint={restoreText?.hint ?? t(restored ? 'planner.incomingUpdateRestoredHint' : 'planner.incomingUpdateHint')}
      />
      <div className="flex flex-wrap items-center gap-2">
        <SaveCopyButton label={t('planner.saveMyVersionAsCopy')} onClick={onSaveCopy} busy={isSavingCopy} />
        <Button type="button" variant="default" size="sm" onClick={onAccept} disabled={isSavingCopy}>
          {restoreText?.accept ?? t('planner.incomingUpdateAccept')}
        </Button>
      </div>
    </BannerShell>
  );
};

/**
 * VersionPreviewBanner — the preview of a saved version: what is shown and
 * that nothing can be changed here; restore it or go back to the current
 * version. Not dismissible (it is the reason the plan is read-only).
 */
interface VersionPreviewBannerProps {
  title: string;
  hint: string;
  /** Fields hidden from this person are left out of the preview. */
  hiddenFieldsHint?: string | null;
  /** „Diese Version wiederherstellen“ (only when this person may). */
  restoreLabel?: string;
  onRestore?: () => void;
  backLabel: string;
  onBack: () => void;
}

export const VersionPreviewBanner = ({ title, hint, hiddenFieldsHint, restoreLabel, onRestore, backLabel, onBack }: VersionPreviewBannerProps) => (
  <BannerShell tone="info" className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
    <div className="space-y-1" data-version-preview-banner="">
      <BannerMessage tone="info" title={title} hint={hint} />
      {hiddenFieldsHint && <p className="pl-6 text-sm">{hiddenFieldsHint}</p>}
    </div>
    <div className="flex shrink-0 flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" onClick={onBack}>{backLabel}</Button>
      {onRestore && restoreLabel && (
        <Button type="button" variant="default" size="sm" onClick={onRestore} data-preview-restore="">{restoreLabel}</Button>
      )}
    </div>
  </BannerShell>
);

/**
 * UnsyncedChangesBanner — saving fails for a while (network or server). The
 * planner keeps retrying; a JSON download is offered as a safety net. Clears
 * automatically once saving succeeds again.
 */
interface UnsyncedChangesBannerProps {
  onDownload: () => void;
}

export const UnsyncedChangesBanner = ({ onDownload }: UnsyncedChangesBannerProps) => {
  const { t } = useTranslation('common');

  return (
    <BannerShell tone="error" alert className="flex items-start gap-2">
      <AlertTriangle className={`mt-0.5 size-4 shrink-0 ${toneIconClasses.error}`} />
      <p className="font-medium">
        <span className={toneTitleClasses.error}>{t('planner.unsyncedChangesBanner')}</span>{' '}
        {t('planner.unsyncedChangesHintBefore')}
        <Button variant="plain" size="none"
          type="button"
          onClick={onDownload}
          className="font-semibold underline underline-offset-4 hover:decoration-2 focus-visible:outline-2 focus-visible:outline-destructive rounded-sm"
        >
          {t('planner.unsyncedChangesLink')}
        </Button>
        {t('planner.unsyncedChangesHintAfter')}
      </p>
    </BannerShell>
  );
};

/** WriteAccessLostBanner — the write permission was withdrawn while the session was open. */
interface WriteAccessLostBannerProps extends SaveCopyProps {
  /** Edits made before the permission was withdrawn did not reach the server. */
  hasUnsavedChanges: boolean;
}

export const WriteAccessLostBanner = ({ onSaveCopy, isSavingCopy, hasUnsavedChanges }: WriteAccessLostBannerProps) => {
  const { t } = useTranslation('common');

  return (
    <BannerShell tone="warning" alert className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <BannerMessage
        tone="warning"
        title={t('planner.writeAccessLostBanner')}
        hint={t(hasUnsavedChanges ? 'planner.writeAccessLostUnsavedHint' : 'planner.writeAccessLostHint')}
      />
      <SaveCopyButton label={t('planner.saveAsCopy')} onClick={onSaveCopy} busy={isSavingCopy} />
    </BannerShell>
  );
};

/** SessionDeletedBanner — the session no longer exists on the server. */
export const SessionDeletedBanner = ({ onSaveCopy, isSavingCopy }: SaveCopyProps) => {
  const { t } = useTranslation('common');

  return (
    <BannerShell tone="warning" alert className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <BannerMessage tone="warning" title={t('planner.sessionDeletedBanner')} hint={t('planner.sessionDeletedHint')} />
      <SaveCopyButton label={t('planner.saveAsNewSession')} onClick={onSaveCopy} busy={isSavingCopy} />
    </BannerShell>
  );
};

/**
 * SyncRejectedBanner — the server refuses this plan, retrying the same state
 * cannot help. With `detail` it names the server's reason (e.g. only the
 * owner may change who sees restricted fields). The way out is right here:
 * undo the change, or go back to the saved state (after a confirmation, it
 * gives up the local changes); the next accepted save clears the banner.
 */
interface SyncRejectedBannerProps {
  onDownload: () => void;
  /** Code and (German) message of the refusal; known codes get a translated text. */
  detail?: { code: string; message: string } | null;
  /** Undoes the latest change; absent when there is nothing to undo. */
  onUndo?: () => void;
  /** Gives up the local state and shows the saved one again. */
  onReloadServerState?: () => void;
}

export const SyncRejectedBanner = ({ onDownload, detail = null, onUndo, onReloadServerState }: SyncRejectedBannerProps) => {
  const { t } = useTranslation('common');
  const [confirmReload, setConfirmReload] = useState(false);
  const isVisibility = detail?.code === 'visibility_owner_only';
  const reason = isVisibility ? t('planner.syncRejectedVisibility') : detail?.message.trim();
  const hint = reason ? t('planner.syncRejectedReasonHint', { reason }) : t('planner.syncRejectedHint');

  return (
    <BannerShell tone="error" alert className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
      <BannerMessage tone="error" title={t(isVisibility ? 'planner.syncRejectedChangeTitle' : 'planner.syncRejectedBanner')} hint={hint} />
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {onUndo && (
          <Button type="button" variant="outline" size="sm" onClick={onUndo}>
            {t('actions.undo')}
          </Button>
        )}
        {onReloadServerState && (
          <Button type="button" variant="outline" size="sm" onClick={() => setConfirmReload(true)}>
            {t('planner.syncRejectedReload')}
          </Button>
        )}
        <Button type="button" variant="outline" size="sm" onClick={onDownload}>
          {t('planner.syncRejectedDownload')}
        </Button>
      </div>
      {onReloadServerState && (
        <ConfirmDialog
          open={confirmReload}
          onOpenChange={setConfirmReload}
          title={t('planner.syncRejectedReloadTitle')}
          description={t('planner.syncRejectedReloadText')}
          confirmLabel={t('planner.syncRejectedReload')}
          cancelLabel={t('planner.syncRejectedReloadCancel')}
          onConfirm={onReloadServerState}
        />
      )}
    </BannerShell>
  );
};

/**
 * ReadOnlyViewBanner — explains a read-only view (a `view` share, the public
 * link, a snapshot, the Ablauf-Link) and offers its way to an own, editable
 * copy. With `onDismiss` it has an X in the top right corner.
 */
interface ReadOnlyViewBannerProps {
  title: string;
  hint: string;
  /** E.g. "Als Kopie speichern" or a link to the login page. */
  action?: ReactNode;
  /** Hides the note (the X). */
  onDismiss?: () => void;
  /** Accessible name of the X; default „Hinweis ausblenden“. */
  dismissLabel?: string;
}

export const ReadOnlyViewBanner = ({ title, hint, action, onDismiss, dismissLabel }: ReadOnlyViewBannerProps) => {
  const { t } = useTranslation('common');
  const closeLabel = dismissLabel ?? t('planner.readOnlyView.dismiss');

  return (
    <BannerShell tone="info" className="flex items-start gap-2">
      <div className="flex min-w-0 flex-1 flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <BannerMessage tone="info" title={title} hint={hint} />
        {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
      </div>
      {onDismiss && (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={onDismiss}
          aria-label={closeLabel}
          title={closeLabel}
          data-readonly-dismiss=""
          className="-my-1.5 -mr-2 shrink-0 text-primary-text hover:bg-primary/10 hover:text-primary-text active:bg-primary/15"
        >
          <X className="h-4 w-4" aria-hidden />
        </Button>
      )}
    </BannerShell>
  );
};

/**
 * LinkRevokedBanner — the link this view was opened with (public link or
 * Ablauf-Link) was turned off or replaced while it was open: what is shown is
 * the last loaded state and no longer updates.
 */
export const LinkRevokedBanner = () => {
  const { t } = useTranslation('common');

  return (
    <BannerShell tone="warning" alert>
      <BannerMessage
        tone="warning"
        title={t('planner.readOnlyView.linkRevokedTitle')}
        hint={t('planner.readOnlyView.linkRevokedHint')}
      />
    </BannerShell>
  );
};
