/** Live Mode recomputes its schedule this often (plus exactly at every step boundary). */
export const PLAY_MODE_TICK_MS = 5_000;

/** The countdown "warns" at most this long before a step ends … */
export const LIVE_WARNING_MS = 120_000;
/** … and at most this share of the step's duration (short steps warn later). */
export const LIVE_WARNING_RATIO = 0.2;
/** A stopped run is kept (and keeps a scheduled window off) this long after it was stopped. */
export const LIVE_EXPIRY_MS = 12 * 60 * 60_000;
/** A run whose last step ended by itself (nobody stopped it) shows "ended" this long, then it is over. */
export const LIVE_ENDED_LINGER_MS = 30 * 60_000;
/** A scheduled day counts as "about to start" this long before its start time (fast polling, manual start follows the plan). */
export const LIVE_LEAD_MS = 30 * 60_000;
/** Manual scrolling pauses following the current step for this long. */
export const LIVE_FOLLOW_PAUSE_MS = 15_000;
/** A rejected live write (409) is re-applied to the newer state at most this often. */
export const LIVE_SYNC_RETRIES = 3;
/** Live actions that can be undone on this device. */
export const LIVE_UNDO_LIMIT = 5;

export const POLLING_INTERVALS = {
  /** While a live run is shared, running or about to start. */
  LIVE: 5_000,
  ACTIVE: 8_000,
  COOLING: 30_000,
  IDLE: 60_000,
} as const;

export const POLLING_AGE_THRESHOLDS = {
  ACTIVE_MS: 60_000,
  COOLING_MS: 300_000,
} as const;

export const DEBOUNCE_TIMES = {
  SERVER_PUT: 1_000,
  /** Upper bound for postponing a PUT while the user keeps editing. */
  SERVER_PUT_MAX_WAIT: 5_000,
} as const;

// Delay before re-attempting a failed PUT (network/server error, not a
// conflict). The delay doubles per consecutive failure up to the maximum.
// Retries repeat until the PUT succeeds, a conflict occurs, or the session
// changes. The native beforeunload dialog handles the worst case.
export const SERVER_PUT_RETRY_MS = 5_000;
export const SERVER_PUT_RETRY_MAX_MS = 60_000;
