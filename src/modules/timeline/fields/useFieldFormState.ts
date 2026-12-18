/**
 * useFieldFormState — the state of a field form (name, type, width,
 * visibility) and what it submits. Shared by FieldForm (details dialog) and
 * the panel views „Neues Feld“ / „Feld bearbeiten“
 * (src/modules/tools/setup/FieldView.tsx).
 */
import { useState } from 'react';
import {
  fieldWidthChoice,
  normalizeFieldVisibility,
  sameFieldVisibility,
  type FieldWidthChoice,
} from '@/lib/plan-fields';
import type { FieldType, FieldVisibility, FieldWidth } from '@/types/workshop';

/**
 * What the form submits. `width` is absent for "Automatisch". `visibleTo`
 * only with the `visibility` prop (the owner): null = everyone, else the
 * chosen persons and teams. New settings of a field go here too, each with
 * its own fieldset.
 */
export interface FieldFormValues {
  name: string;
  type: FieldType;
  width?: FieldWidth;
  visibleTo?: FieldVisibility | null;
}

export interface FieldFormStateOptions {
  initialName?: string;
  initialType?: FieldType;
  initialWidth?: FieldWidth;
  canUploadFiles: boolean;
  /** "Sichtbar für" is offered (the owner): the field's restriction so far. */
  visibility?: { initial?: FieldVisibility };
}

/**
 * The state of a field form (name, type, width, visibility): shared by the
 * inline form below (details dialog) and the panel view „Neues Feld“ /
 * „Feld bearbeiten“ (src/modules/tools/setup/FieldView.tsx).
 */
export const useFieldFormState = ({
  initialName = '',
  initialType = 'longtext',
  initialWidth,
  canUploadFiles,
  visibility,
}: FieldFormStateOptions) => {
  const [name, setName] = useState(initialName);
  const [type, setType] = useState<FieldType>(initialType);
  const initialWidthChoice = fieldWidthChoice(initialWidth);
  const [width, setWidth] = useState<FieldWidthChoice>(initialWidthChoice);
  const initialVisibleTo = visibility?.initial !== undefined ? normalizeFieldVisibility(visibility.initial) : null;
  const [visibleTo, setVisibleTo] = useState<FieldVisibility | null>(initialVisibleTo);

  const trimmed = name.trim();
  const sameVisibility = sameFieldVisibility(
    { visibleTo: initialVisibleTo ?? undefined },
    { visibleTo: visibleTo ?? undefined },
  );
  const unchanged = trimmed === initialName.trim() && type === initialType && width === initialWidthChoice && sameVisibility;
  const valid = trimmed.length > 0 && (type !== 'file' || canUploadFiles);
  const values = (): FieldFormValues => ({
    name: trimmed,
    type,
    ...(width !== 'auto' && { width }),
    ...(visibility && { visibleTo }),
  });
  return { name, setName, type, setType, width, setWidth, visibleTo, setVisibleTo, trimmed, unchanged, valid, values };
};
