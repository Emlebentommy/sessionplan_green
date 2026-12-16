/**
 * Router state between the version preview and the planner: coming back
 * reopens „Verlauf und Versionen“ on that version, and a restore made in the
 * preview is announced by the planner (with „Rückgängig“). Router state, so a
 * reload or Back does not repeat it; the planner clears it once read.
 */
import type { VersionRef } from '@/lib/api/types';

export interface HistoryRouterState {
  history?: { tab: 'activity' | 'versions'; versionId?: number | null };
  restored?: {
    version: VersionRef;
    /** The version a „Rückgängig“ restores (null: nothing to undo, e.g. unchanged). */
    beforeRestoreId: number | null;
  };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** The history part of a router state, or null. */
export const readHistoryRouterState = (state: unknown): HistoryRouterState | null => {
  if (!isRecord(state)) return null;
  const result: HistoryRouterState = {};
  const history = state.history;
  if (isRecord(history) && (history.tab === 'activity' || history.tab === 'versions')) {
    result.history = { tab: history.tab, versionId: typeof history.versionId === 'number' ? history.versionId : null };
  }
  const restored = state.restored;
  if (isRecord(restored) && isRecord(restored.version) && typeof restored.version.id === 'number') {
    const version = restored.version as unknown as VersionRef;
    result.restored = {
      version: { id: version.id, name: typeof version.name === 'string' ? version.name : null, kind: version.kind, createdAt: String(version.createdAt ?? '') },
      beforeRestoreId: typeof restored.beforeRestoreId === 'number' ? restored.beforeRestoreId : null,
    };
  }
  return result.history || result.restored ? result : null;
};
