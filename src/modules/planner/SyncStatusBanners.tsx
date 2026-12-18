import type { SyncFailureDetail, SyncFailureReason } from '@/lib/workshopServer';
import {
  IncomingUpdateBanner,
  SessionDeletedBanner,
  SyncRejectedBanner,
  UnsyncedChangesBanner,
  WriteAccessLostBanner,
} from './SessionBanners';

interface SyncStatusBannersProps {
  incomingUpdate: boolean;
  /** The local edits of a conflict were restored from an earlier visit. */
  restoredConflict?: boolean;
  /** The conflicting state comes from a restore of a saved version (its texts). */
  incomingRestoreText?: { title: string; hint: string; accept: string } | null;
  hasUnsyncedChanges: boolean;
  syncFailureReason: SyncFailureReason | null;
  /** Why a `rejected` save was refused (server code and message). */
  syncFailureDetail?: SyncFailureDetail | null;
  onAcceptIncomingUpdate: () => void;
  /** Saves the local state as a new session of the logged-in person. */
  onSaveCopy: () => void;
  isSavingCopy: boolean;
  onDownload: () => void;
  /** Undo for a refused save; absent when there is nothing to undo. */
  onUndo?: () => void;
  /** After a refused save: back to the saved state. */
  onReloadServerState?: () => void;
}

/**
 * The banner, if any, for the sync state of a stored session. An ended login
 * shows none: the app redirects to the login page and keeps the edits.
 */
export const SyncStatusBanners = ({
  incomingUpdate,
  restoredConflict = false,
  incomingRestoreText = null,
  hasUnsyncedChanges,
  syncFailureReason,
  syncFailureDetail = null,
  onAcceptIncomingUpdate,
  onSaveCopy,
  isSavingCopy,
  onDownload,
  onUndo,
  onReloadServerState,
}: SyncStatusBannersProps) => {
  if (incomingUpdate) {
    return (
      <IncomingUpdateBanner
        onAccept={onAcceptIncomingUpdate}
        onSaveCopy={onSaveCopy}
        isSavingCopy={isSavingCopy}
        restored={restoredConflict}
        restoreText={incomingRestoreText}
      />
    );
  }
  if (syncFailureReason === 'deleted') return <SessionDeletedBanner onSaveCopy={onSaveCopy} isSavingCopy={isSavingCopy} />;
  if (syncFailureReason === 'forbidden') {
    return <WriteAccessLostBanner onSaveCopy={onSaveCopy} isSavingCopy={isSavingCopy} hasUnsavedChanges={hasUnsyncedChanges} />;
  }
  if (syncFailureReason === 'rejected') {
    return (
      <SyncRejectedBanner
        onDownload={onDownload}
        detail={syncFailureDetail}
        onUndo={onUndo}
        onReloadServerState={onReloadServerState}
      />
    );
  }
  if (syncFailureReason === 'server') return <UnsyncedChangesBanner onDownload={onDownload} />;
  return null;
};
