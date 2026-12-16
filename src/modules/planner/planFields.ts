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
import type { AttachmentRef, FieldWidth, PlanField } from '@/types/workshop';
import type { NewPlanField } from '@/lib/plan-fields';

/** Notes and material of the plan as the cards and the details show them. */
export interface PlanBuiltinFields {
  /** Notes are always shown; absent width = automatic. */
  notes: { width?: FieldWidth };
  /** Material only when switched on (off by default); its values stay stored either way. */
  material: { enabled: boolean; width?: FieldWidth };
}

export interface PlanFieldsContextValue {
  /** The plan's own fields in order (without notes and material). */
  fields: PlanField[];
  /** Notes and material: whether material is shown, their widths. */
  builtins: PlanBuiltinFields;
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
  addField?: (field: NewPlanField) => string | null;
  /**
   * Most own fields this person may have: 20 minus the fields restricted to
   * others (hidden from them, but counted). Absent = 20.
   */
  maxFields?: number;
  /**
   * Who may read a restricted field, as the text of its lock badge (e.g.
   * „Sichtbar für Technik, Anna Berg und die Eigentümer*in“); null for fields
   * everyone sees. Absent outside a planner (no badges).
   */
  fieldAudience?: (field: PlanField) => string | null;
  /**
   * Fields hidden from this person exist (they are not the owner): an item
   * that looks empty may still hold values they cannot see, so it is never
   * removed silently (Backspace in an empty title) and its deletion offers Undo.
   */
  hasHiddenFields?: boolean;
}

const NO_FIELDS: PlanField[] = [];

/** Without a plan: notes automatic, material off (the default of every plan). */
export const DEFAULT_PLAN_BUILTINS: PlanBuiltinFields = { notes: {}, material: { enabled: false } };

export const DEFAULT_PLAN_FIELDS: PlanFieldsContextValue = {
  fields: NO_FIELDS,
  builtins: DEFAULT_PLAN_BUILTINS,
  attachmentHref: () => null,
  maxUploadBytes: 0,
};

export const PlanFieldsContext = createContext<PlanFieldsContextValue>(DEFAULT_PLAN_FIELDS);

/** The plan's fields and file access (no fields and material off outside a planner). */
export const usePlanFields = (): PlanFieldsContextValue => useContext(PlanFieldsContext);
