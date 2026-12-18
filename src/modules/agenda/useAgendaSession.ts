/**
 * useAgendaSession — Loads the Ablauf-Link (`/api/agenda/{token}`) and keeps it current.
 *
 * Role: The Ablauf view's small counterpart of the planner sync: one load,
 *       then cheap version polls (`/api/agenda/{token}/version`, which also
 *       carries the shared Live Mode state) at the public link's pace – every
 *       5 s while Live Mode runs or is about to start (the live channel asks
 *       for it), otherwise 8 s, 30 s or 60 s depending on how recently the
 *       plan changed. A newer version reloads the agenda. A hidden tab does
 *       not poll and polls at once when it becomes visible again, as on
 *       focus and when the device comes back online. When a poll finds the
 *       link disabled or replaced (404), polling stops and `revoked` is set;
 *       the last loaded state stays on screen.
 * Used by: AgendaView
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createLiveChannel, type LiveChannel } from '@/lib/liveSync';
import { POLLING_AGE_THRESHOLDS, POLLING_INTERVALS } from '@/lib/timing';
import { fetchPlanVersion, loadPlan, type AgendaSource, type LoadErrorKind } from '@/lib/workshopServer';
import type { WorkshopData } from '@/types/workshop';

export interface AgendaSessionState {
  status: 'loading' | 'ready' | 'error';
  /** Why it could not be opened (status `error`). */
  error: LoadErrorKind | null;
  /** The agenda data (only what the link shows); null until loaded. */
  plan: WorkshopData | null;
  /** Session title as the server keeps it. */
  title: string;
  /** A poll found the link disabled or replaced: the last loaded state stays. */
  revoked: boolean;
  /** Shared Live Mode state as received (also measures the clock offset). */
  liveChannel: LiveChannel;
  /** Loads again after an error. */
  retry: () => void;
}

interface Loaded {
  status: AgendaSessionState['status'];
  error: LoadErrorKind | null;
  plan: WorkshopData | null;
  title: string;
}

export function useAgendaSession(token: string): AgendaSessionState {
  const [source] = useState<AgendaSource>(() => ({ kind: 'agenda', token }));
  const [liveChannel] = useState<LiveChannel>(createLiveChannel);
  const [loaded, setLoaded] = useState<Loaded>({ status: 'loading', error: null, plan: null, title: '' });
  const [revoked, setRevoked] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const versionRef = useRef(0);
  const changedAtRef = useRef(Date.now());

  useEffect(() => {
    let cancelled = false;
    void loadPlan(source).then((result) => {
      if (cancelled) return;
      if (result.status === 'error') {
        setLoaded({ status: 'error', error: result.kind, plan: null, title: '' });
        return;
      }
      const { plan } = result;
      if (plan.live) liveChannel.publish(plan.live);
      versionRef.current = plan.version;
      changedAtRef.current = Date.now();
      setLoaded({ status: 'ready', error: null, plan: plan.data, title: plan.info.title });
    });
    return () => {
      cancelled = true;
    };
  }, [source, liveChannel, attempt]);

  const ready = loaded.status === 'ready';
  useEffect(() => {
    if (!ready || revoked) return;
    let cancelled = false;
    let polling = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    const interval = (): number => {
      if (liveChannel.wantsFastPolling()) return POLLING_INTERVALS.LIVE;
      const age = Date.now() - changedAtRef.current;
      if (age < POLLING_AGE_THRESHOLDS.ACTIVE_MS) return POLLING_INTERVALS.ACTIVE;
      if (age < POLLING_AGE_THRESHOLDS.COOLING_MS) return POLLING_INTERVALS.COOLING;
      return POLLING_INTERVALS.IDLE;
    };
    const schedule = (delay = interval()) => {
      clearTimeout(timeoutId);
      if (!cancelled) timeoutId = setTimeout(() => void poll(), delay);
    };

    const pollOnce = async (): Promise<'stop' | 'continue'> => {
      const answer = await fetchPlanVersion(source);
      if (cancelled) return 'stop';
      if (answer.status === 'gone') {
        setRevoked(true);
        return 'stop';
      }
      if (answer.status !== 'ok') return 'continue';
      if (answer.live) liveChannel.publish(answer.live);
      if (answer.version <= versionRef.current) return 'continue';
      const result = await loadPlan(source);
      if (cancelled) return 'stop';
      if (result.status === 'error') {
        if (result.kind !== 'linkNotFound') return 'continue';
        setRevoked(true);
        return 'stop';
      }
      const { plan } = result;
      if (plan.live) liveChannel.publish(plan.live);
      if (plan.version > versionRef.current) {
        versionRef.current = plan.version;
        changedAtRef.current = Date.now();
        setLoaded({ status: 'ready', error: null, plan: plan.data, title: plan.info.title });
      }
      return 'continue';
    };

    const poll = async () => {
      if (cancelled || polling) return;
      // A hidden tab waits for `visibilitychange`; offline waits for `online`.
      if (document.visibilityState === 'hidden' || navigator.onLine === false) return;
      polling = true;
      let next: 'stop' | 'continue' = 'continue';
      try {
        next = await pollOnce();
      } catch (error) {
        console.error('Polling the agenda failed:', error);
      } finally {
        polling = false;
      }
      if (next === 'continue') schedule();
    };

    const pollNow = () => {
      if (polling) return;
      clearTimeout(timeoutId);
      void poll();
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') pollNow();
    };
    // Live Mode just asked for (or gave up) fast polling: ask now, then at the new pace.
    const handleFastPolling = () => {
      if (!polling) schedule(liveChannel.wantsFastPolling() ? 0 : interval());
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('focus', pollNow);
    window.addEventListener('online', pollNow);
    const stopFastPolling = liveChannel.onFastPollingChange(handleFastPolling);
    schedule();
    return () => {
      cancelled = true;
      clearTimeout(timeoutId);
      stopFastPolling();
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('focus', pollNow);
      window.removeEventListener('online', pollNow);
    };
  }, [ready, revoked, source, liveChannel]);

  const retry = useCallback(() => {
    setLoaded({ status: 'loading', error: null, plan: null, title: '' });
    setAttempt((count) => count + 1);
  }, []);

  return { ...loaded, revoked, liveChannel, retry };
}
