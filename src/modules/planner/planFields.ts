/**
 * planFields — The own fields of the plan shown by the planner, and how its
 * file values are reached.
 *
 * WorkshopPlanner provides it, so every card (blocks, groups, breakouts,
 * blocks in rooms) and the details dialog can show and edit the fields
 * without threading them through the timeline. Radix portals keep React
 * context, so dialogs and popovers read it too. Defaults to no fields, no
 * downloads and no uploads, so components keep working on their own (tests,
 * previews).
 */
import { createContext, useContext } from 'react';
import type { AttachmentRef, PlanField } from '@/types/workshop';

export interface PlanFieldsContextValue {
  /** The plan's own fields in order (without notes and material). */
  fields: PlanField[];
  /**
   * Download URL of a file value; null where files cannot be downloaded
   * (snapshot links carry only the names).
   */
  attachmentHref: (ref: AttachmentRef) => string | null;
  /**
   * Uploads a file to the session and resolves with the value to store.
   * Absent where nothing can be uploaded (read-only views, public link,
   * snapshot, uploads off on the server).
   */
  upload?: (file: File, options?: { signal?: AbortSignal }) => Promise<AttachmentRef>;
  /** Largest file the server accepts, in bytes; 0 = uploads are off. */
  maxUploadBytes: number;
  /** Adds a field for all items ("+ Feld für alle Blöcke"); returns its ID or null. Absent when read-only. */
  addField?: (field: Omit<PlanField, 'id'>) => string | null;
}

const NO_FIELDS: PlanField[] = [];

export const DEFAULT_PLAN_FIELDS: PlanFieldsContextValue = {
  fields: NO_FIELDS,
  attachmentHref: () => null,
  maxUploadBytes: 0,
};

export const PlanFieldsContext = createContext<PlanFieldsContextValue>(DEFAULT_PLAN_FIELDS);

/** The plan's fields and file access (no fields outside a planner). */
export const usePlanFields = (): PlanFieldsContextValue => useContext(PlanFieldsContext);
