/**
 * planPeople — Assigning persons to items from anywhere in the timeline.
 *
 * WorkshopPlanner provides the `useWorkshop` assignment mutations while the
 * plan can be edited, so the "+" on cards (AssignPersonsButton) needs no
 * callbacks threaded through every card and container. Each action is one
 * undo step and returns its history key (null when nothing changed). Empty
 * (no actions) in read-only planners and outside a planner, so components
 * work on their own (tests, previews) and offer nothing to change.
 */
import { createContext, useContext } from 'react';
import type { Person } from '@/types/workshop';

export interface PlanPeopleActions {
  /** Assigns persons (missing ones appended); with `laneIndex` also to that room of a breakout. */
  assignPersons?: (itemId: string, personIds: readonly string[], laneIndex?: number) => string | null;
  /** Takes persons off an item (without `laneIndex` also off all rooms of a breakout), or off one room. */
  unassignPersons?: (itemId: string, personIds: readonly string[], laneIndex?: number) => string | null;
  /** Assigns the team's current members („Ganzes Team“), the missing ones only. */
  assignTeam?: (itemId: string, teamId: string, laneIndex?: number) => string | null;
  /** Creates a person (or reuses the one linked to the same account) and assigns it: one undo step. */
  createPersonOnItem?: (
    itemId: string,
    person: Pick<Person, 'name' | 'color' | 'userId'>,
    laneIndex?: number,
  ) => { personId: string; stepKey: string | null } | null;
}

const NO_ACTIONS: PlanPeopleActions = {};

export const PlanPeopleActionsContext = createContext<PlanPeopleActions>(NO_ACTIONS);

/** The assignment actions (none while read-only or outside a planner). */
export const usePlanPeopleActions = (): PlanPeopleActions => useContext(PlanPeopleActionsContext);
