/**
 * planMembers — The accounts with access to the session the planner shows
 * (owner and shares, from `useSessionMembers`).
 *
 * Persons linked to such an account (`Person.userId`) show its picture, and
 * the details dialog offers the accounts that are not linked yet. Public and
 * snapshot links always get {@link NO_MEMBERS}, so they never show pictures
 * of accounts. Defaults to no members, so components keep working on their
 * own (tests, previews).
 */
import { createContext, useContext } from 'react';
import type { SessionMember } from '@/lib/api/types';

export interface PlanMembers {
  /** Members by account ID. */
  byId: ReadonlyMap<number, SessionMember>;
  /** Owner first, then the shares by name. */
  list: readonly SessionMember[];
  /** The logged-in person's account ID, or null. */
  currentUserId: number | null;
  /** False until the list has been loaded once (nothing is known about access yet). */
  loaded: boolean;
}

export const NO_MEMBERS: PlanMembers = { byId: new Map(), list: [], currentUserId: null, loaded: false };

/** Builds the context value from the members list (null = not loaded yet). */
export const planMembersOf = (list: readonly SessionMember[] | null, currentUserId: number | null): PlanMembers =>
  list === null && currentUserId === null
    ? NO_MEMBERS
    : { byId: new Map((list ?? []).map((member) => [member.id, member])), list: list ?? [], currentUserId, loaded: list !== null };

export const PlanMembersContext = createContext<PlanMembers>(NO_MEMBERS);

/** The session's members (none outside a stored session or a planner). */
export const usePlanMembers = (): PlanMembers => useContext(PlanMembersContext);
