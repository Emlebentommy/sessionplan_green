/**
 * @file pendingSnapshotImport — A snapshot someone wants to take over into
 * their sessions while logged out.
 *
 * The plan lives in the link's hash, which the trip through the login page
 * would lose (and which is too long for `?next=`). It waits in this tab's
 * `sessionStorage` until `/snapshot` is opened again after the login.
 */
const KEY = 'sp:pending-snapshot-import';

export interface PendingSnapshotImport {
  /** The `#data=` payload of the snapshot link, without `#data=`. */
  encoded: string;
  /** `?day=` of the link, if any. */
  day: string | null;
}

export const savePendingSnapshotImport = (pending: PendingSnapshotImport): void => {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(pending));
  } catch {
    // Storage disabled: after the login the person opens the link once more.
  }
};

/** The waiting import, or null. */
export const readPendingSnapshotImport = (): PendingSnapshotImport | null => {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const { encoded, day } = parsed as Record<string, unknown>;
    if (typeof encoded !== 'string' || encoded === '') return null;
    return { encoded, day: typeof day === 'string' ? day : null };
  } catch {
    return null;
  }
};

export const clearPendingSnapshotImport = (): void => {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // Storage disabled: there is nothing waiting either.
  }
};
