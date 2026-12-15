/**
 * playModeUtils — Short import path for what other modules need from Live Mode.
 *
 * The timetable itself lives in liveSchedule.ts (steps, schedule, item
 * states) and liveRun.ts (the run and its actions).
 */
export type { PlayState } from './liveSchedule';
export { timeToMinutes } from './clock-time';
