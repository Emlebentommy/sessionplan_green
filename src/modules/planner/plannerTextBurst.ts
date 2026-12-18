/**
 * plannerTextBurst — Undo grouping for typing into a text field of an item.
 *
 * WorkshopPlanner provides useWorkshop's beginTextBurst / endTextBurst. Text
 * fields on cards (notes, own text fields) and block titles call `begin` when
 * they get the focus and `end` when they lose it: the edits in between form
 * one undo step per burst (a pause of 1.5 s or 15 s of typing start a new
 * one). Defaults to doing nothing, so components keep working on their own
 * (tests, previews, read-only views).
 */
import { createContext, useContext } from 'react';

export interface PlannerTextBurst {
  /** Typing into `fieldKey` (`title`, `notes` or an own field's ID) of the item starts. */
  begin: (itemId: string, fieldKey: string) => void;
  /** The field lost the focus: the next edit is a new undo step. */
  end: () => void;
}

const noop = () => {};

export const PlannerTextBurstContext = createContext<PlannerTextBurst>({ begin: noop, end: noop });

export const usePlannerTextBurst = (): PlannerTextBurst => useContext(PlannerTextBurstContext);
