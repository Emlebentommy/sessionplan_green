/**
 * useSessionMembers — The accounts with access to a stored session (owner and
 * shares, `GET /api/sessions/{id}/members`), for the pictures of linked
 * persons and the person picker of the details dialog.
 *
 * - Loads once `enabled` turns true (after the plan has loaded), again when
 *   `refreshKey` changes (share changes in this tab) and when the tab becomes
 *   visible again, at most once a minute.
 * - A running request is aborted when a newer one starts or the planner
 *   unmounts. A failed load keeps the previous list (no toast): pictures fall
 *   back to initials, nothing else depends on it.
 * - Returns null until the first list has arrived (so "no access any more"
 *   is not claimed before anything is known).
 * - Never called for public or snapshot links (pass `sessionId: null`), so
 *   anonymous views never request account data.
 *
 * Used by: src/components/states/WorkshopPlanner.tsx
 */
import { useEffect, useRef, useState } from 'react';
import { getSessionMembers } from '@/lib/api/shares';
import type { SessionMember } from '@/lib/api/types';

/** Least time between two reloads caused by the tab becoming visible. */
export const MEMBERS_VISIBILITY_REFRESH_MS = 60_000;

export interface UseSessionMembersOptions {
  /** Load only while true (e.g. the plan has loaded without error). */
  enabled: boolean;
  /** Any value; a change reloads the list (e.g. the sharing state after a share change). */
  refreshKey?: unknown;
}

export function useSessionMembers(
  sessionId: string | null,
  { enabled, refreshKey }: UseSessionMembersOptions,
): readonly SessionMember[] | null {
  const [members, setMembers] = useState<readonly SessionMember[] | null>(null);
  const [visibilityTick, setVisibilityTick] = useState(0);
  const lastLoadRef = useRef(0);
  const active = enabled && sessionId !== null;

  useEffect(() => {
    if (!active) return;
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastLoadRef.current < MEMBERS_VISIBILITY_REFRESH_MS) return;
      setVisibilityTick((tick) => tick + 1);
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [active]);

  useEffect(() => {
    if (!active || sessionId === null) return;
    const controller = new AbortController();
    lastLoadRef.current = Date.now();
    getSessionMembers(sessionId, { signal: controller.signal })
      .then((list) => {
        if (!controller.signal.aborted && Array.isArray(list)) setMembers(list);
      })
      .catch(() => {
        // Keep the previous list: pictures fall back to initials at worst.
      });
    return () => controller.abort();
  }, [active, sessionId, refreshKey, visibilityTick]);

  return active ? members : null;
}
