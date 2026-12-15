/**
 * Router state that asks the planner to begin a new, empty session right away,
 * as if the user had pressed "Add block": pass it when navigating to a freshly
 * created session (`navigate(sessionPath(id), { state: START_PLAN_STATE })`).
 */
export const START_PLAN_STATE = { startPlan: true } as const;

export const isStartPlanState = (state: unknown): boolean =>
  typeof state === 'object' && state !== null && (state as { startPlan?: unknown }).startPlan === true;
