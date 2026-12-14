/**
 * plannerReadOnly — Whether the planner around a component is read-only.
 *
 * WorkshopPlanner provides it for views without edit permission (a `view`
 * share, a withdrawn write permission, the public link, a snapshot). Editing
 * controls of the timeline and the header read it and render as plain text or
 * not at all, so no deep prop threading is needed. Defaults to editable, so
 * components keep working on their own (tests, previews).
 */
import { createContext, useContext } from 'react';

export const PlannerReadOnlyContext = createContext(false);

/** True inside a read-only planner. */
export const usePlannerReadOnly = (): boolean => useContext(PlannerReadOnlyContext);
