/**
 * planTeams — The teams of the plan shown by the planner.
 *
 * WorkshopPlanner provides them, so avatars (team in the tooltip), the room
 * person picker and the details dialog can group persons by team without
 * threading `teams` through every card. Defaults to no teams, so components
 * keep working on their own (tests, previews).
 */
import { createContext, useContext } from 'react';
import type { Team } from '@/types/workshop';

const NO_TEAMS: Team[] = [];

export const PlanTeamsContext = createContext<Team[]>(NO_TEAMS);

/** The plan's teams (empty without teams or outside a planner). */
export const usePlanTeams = (): Team[] => useContext(PlanTeamsContext);
