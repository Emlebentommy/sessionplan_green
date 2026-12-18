/**
 * plannerLayout — Whether the planner around a component shows the session in
 * „Breite Ansicht“ (`layout.wide`) right now.
 *
 * WorkshopPlanner provides it: true only when the session has the setting AND
 * the viewport is at least `lg` (1024 px), the same gate as the CSS of the
 * timeline column (`[data-wide-view]` in `src/index.css`). Components that
 * adapt beyond CSS (breakout room columns) read it instead of the plan.
 * Defaults to false, so components keep working on their own (tests, previews).
 */
import { createContext, useContext } from 'react';

export const PlannerWideContext = createContext(false);

/** True inside a planner that shows „Breite Ansicht“ (session setting on, viewport ≥ lg). */
export const usePlannerWide = (): boolean => useContext(PlannerWideContext);
