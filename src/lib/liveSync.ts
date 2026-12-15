/**
 * liveSync — Hand-over of the shared Live Mode state from the plan sync to Live Mode.
 *
 * Role: The plan sync (useWorkshopServerSync) sees the live envelope with
 *       every load and version poll; Live Mode (useLiveRun) reads it from here
 *       and asks for faster polling while a run is shared, running or about to
 *       start. Each answer also measures the clock offset to the server (live
 *       timestamps are server milliseconds): `serverTime − midpoint of the
 *       request`, the median of the last few answers.
 * Used by: useWorkshopServerSync (publishes), useLiveRun (reads, writes back its own PUT answers)
 */
import type { LiveEnvelope, LiveResponse, PublicLiveEnvelope } from '@/lib/api/types';

/** A live envelope as received, with the clock it was measured against. */
export interface LiveSnapshot {
  /** The public link's envelope has no `updatedBy` (null here). */
  live: LiveEnvelope;
  /** `serverTime` as epoch ms. */
  serverMs: number;
  /** Local epoch ms halfway through the request. */
  localMs: number;
}

export interface LiveChannel {
  /** Newest envelope seen (by version); null before the first. */
  latest(): LiveSnapshot | null;
  /** Records an answer: a newer (or equal) version replaces the latest one; always a clock sample. */
  publish(snapshot: LiveSnapshot): void;
  subscribe(listener: () => void): () => void;
  /** Server clock minus local clock in ms (0 before the first answer). */
  skewMs(): number;
  /** Live Mode wants answers every few seconds (see POLLING_INTERVALS.LIVE). */
  setFastPolling(on: boolean): void;
  wantsFastPolling(): boolean;
  /** Called when `setFastPolling` changes the wish. */
  onFastPollingChange(listener: () => void): () => void;
}

const SKEW_SAMPLES = 5;

/** Turns an API answer with `live` + `serverTime` into a snapshot; null when either is missing. */
export const toLiveSnapshot = (
  answer: { live?: LiveEnvelope | PublicLiveEnvelope; serverTime?: string } | LiveResponse<LiveEnvelope | PublicLiveEnvelope>,
  startedAt: number,
  finishedAt: number,
): LiveSnapshot | null => {
  const { live, serverTime } = answer;
  const serverMs = typeof serverTime === 'string' ? Date.parse(serverTime) : NaN;
  if (!live || typeof live !== 'object' || typeof live.version !== 'number' || Number.isNaN(serverMs)) return null;
  return {
    live: {
      version: live.version,
      updatedAt: live.updatedAt ?? null,
      updatedBy: ('updatedBy' in live ? live.updatedBy : null) ?? null,
      state: live.state ?? null,
    },
    serverMs,
    localMs: (startedAt + finishedAt) / 2,
  };
};

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};

export const createLiveChannel = (): LiveChannel => {
  let latest: LiveSnapshot | null = null;
  let samples: number[] = [];
  let fast = false;
  const listeners = new Set<() => void>();
  const fastListeners = new Set<() => void>();

  return {
    latest: () => latest,
    publish(snapshot) {
      samples = [...samples, snapshot.serverMs - snapshot.localMs].slice(-SKEW_SAMPLES);
      if (latest && snapshot.live.version < latest.live.version) return;
      const changed = !latest
        || latest.live.version !== snapshot.live.version
        || JSON.stringify(latest.live.state) !== JSON.stringify(snapshot.live.state);
      // Unchanged: keep the object, readers compare by identity.
      if (!changed) return;
      latest = snapshot;
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    skewMs: () => (samples.length > 0 ? Math.round(median(samples)) : 0),
    setFastPolling(on) {
      if (fast === on) return;
      fast = on;
      fastListeners.forEach((listener) => listener());
    },
    wantsFastPolling: () => fast,
    onFastPollingChange(listener) {
      fastListeners.add(listener);
      return () => fastListeners.delete(listener);
    },
  };
};
