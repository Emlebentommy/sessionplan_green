import type { SyncFailureReason } from '@/lib/workshopServer';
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
  hasUnsyncedChanges: boolean;
  syncFailureReason: SyncFailureReason | null;
  onAcceptIncomingUpdate: () => void;
  /** Saves the local state as a new session of the logged-in person. */
  onSaveCopy: () => void;
  isSavingCopy: boolean;
  onDownload: () => void;
}

/**
 * The banner, if any, for the sync state of a stored session. An ended login
 * shows none: the app redirects to the login page and keeps the edits.
 */
export const SyncStatusBanners = ({
  incomingUpdate,
  restoredConflict = false,
  hasUnsyncedChanges,
  syncFailureReason,
  onAcceptIncomingUpdate,
  onSaveCopy,
  isSavingCopy,
  onDownload,
}: SyncStatusBannersProps) => {
  if (incomingUpdate) {
    return (
      <IncomingUpdateBanner
        onAccept={onAcceptIncomingUpdate}
        onSaveCopy={onSaveCopy}
        isSavingCopy={isSavingCopy}
        restored={restoredConflict}
      />
    );
  }
  if (syncFailureReason === 'deleted') return <SessionDeletedBanner onSaveCopy={onSaveCopy} isSavingCopy={isSavingCopy} />;
  if (syncFailureReason === 'forbidden') {
    return <WriteAccessLostBanner onSaveCopy={onSaveCopy} isSavingCopy={isSavingCopy} hasUnsavedChanges={hasUnsyncedChanges} />;
  }
  if (syncFailureReason === 'rejected') return <SyncRejectedBanner onDownload={onDownload} />;
  if (syncFailureReason === 'server') return <UnsyncedChangesBanner onDownload={onDownload} />;
  return null;
};
