/**
 * BlockPreview — The fields of an item on its card: notes and the plan's own
 * fields, the same for blocks, groups, breakouts and blocks in rooms.
 *
 * - One wrapping row of cells, in panel order: notes, then the own fields,
 *   each with its name as a small label above a value („Notizen“ too as soon
 *   as the plan has own fields, so side-by-side columns line up). Each cell
 *   has a width (`data-width`, see `ownCellWidth` / `notesCellWidth`):
 *   content, full, half or third. The root is a CSS container: halves and
 *   thirds stand side by side on wide cards and below each other on narrow
 *   ones (phones, nested cards, print; `src/index.css`). Narrow rooms
 *   (`stackFields`) use one column for values; empty text fields there are
 *   short placeholders that share a line.
 * - Editable cards (not on phones): every text field (notes and own text
 *   fields) is written to in place (CardTextField). An empty one is an empty
 *   editor with its placeholder („Notizen …“), invisible until the card is
 *   hovered or focused but keeping its space, so nothing moves under the
 *   pointer; touch screens always show it.
 * - Below (editable cards only): empty link and file fields as slots
 *   („Links…“). The row keeps its place and fades in with the card's hover or
 *   focus (`group/item`); a link slot opens the link form, a file slot the
 *   file picker.
 *
 * Read-only views and phones show only filled fields (phones edit everything
 * in the details drawer). (The former built-in „Material“ is an own field
 * since wave 6.)
 */
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { useIsMobile } from '@/hooks/use-mobile';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';
import { usePlanFields } from '@/modules/planner/planFields';
import {
  MAX_LONGTEXT_LENGTH,
  getFieldValue,
  getFileValues,
  getLinkValues,
  getTextValue,
  hasFieldValue,
  notesCellWidth,
  ownCellWidth,
  setFieldValue,
} from '@/lib/plan-fields';
import type { FieldValue, ItemUpdate, PlanField, WorkshopItem } from '@/types/workshop';
import { FieldText } from './fields/InlineEditableField';
import { CardTextField } from './fields/CardTextField';
import { CustomFieldValue } from './fields/CustomFieldValue';
import { FieldSlotRow, type FieldSlot } from './fields/FieldSlotRow';
import { FIELD_TYPE_ICONS } from './fields/fieldIcons';
import { useFieldUploads } from './fields/useFieldUploads';

interface BlockPreviewProps {
  item: WorkshopItem;
  showFullText?: boolean;
  /** Narrow rooms: all fields in one column. */
  stackFields?: boolean;
  /** Narrow rooms: the empty-field slots as icons only. */
  compactSlots?: boolean;
  onUpdate?: (updates: ItemUpdate) => void;
}

/** Own fields holding text (written to in place on editable cards). */
const isTextField = (field: PlanField) => field.type === 'longtext';

export const BlockPreview = ({
  item,
  showFullText = false,
  stackFields = false,
  compactSlots = false,
  onUpdate,
}: BlockPreviewProps) => {
  const isMobile = useIsMobile();
  const readOnly = usePlannerReadOnly();
  const { fields, builtins, fieldAudience } = usePlanFields();
  const canEdit = !!onUpdate && !isMobile && !readOnly;
  const { t } = useTranslation(['fields', 'common']);

  // Typing, uploads and added links are applied as functions of the item as it is then
  // (ItemUpdate), so edits finishing before the next render all stay.
  const itemRef = useRef(item);
  itemRef.current = item;
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;
  const appendValue = (fieldId: string, append: (current: WorkshopItem, field: PlanField) => FieldValue) =>
    onUpdateRef.current?.((current) => {
      const field = fieldsRef.current.find((f) => f.id === fieldId);
      return field ? setFieldValue(current, fieldId, append(current, field)) : {};
    });
  const uploads = useFieldUploads({
    getFiles: (fieldId) => {
      const field = fields.find((f) => f.id === fieldId);
      return field ? getFileValues(itemRef.current, field) : [];
    },
    addFile: (fieldId, file) => appendValue(fieldId, (current, field) => [...getFileValues(current, field), file]),
  });

  const notes = item.notes || '';
  const notesName = t('common:dialog.notes');
  // „Notizen“ gets its label as soon as there are own fields: the columns line up.
  const notesLabelled = fields.length > 0;
  const notesWidth = notesCellWidth(builtins.notes.width);
  const hasNotes = notes.trim() !== '';

  const isFilled = (field: PlanField) =>
    hasFieldValue(getFieldValue(item, field)) || (uploads.pending[field.id]?.length ?? 0) > 0;
  // Editors write to every text field in place; links and files show when filled (else a slot).
  const shownFields = fields.filter((field) => (canEdit && isTextField(field)) || isFilled(field));

  // Many empty text fields (more than the two of a new session): the empty ones share lines as
  // short placeholders, so a card at rest is not mostly empty space (nothing moves on hover).
  const emptyTextCount = canEdit
    ? (hasNotes ? 0 : 1) + shownFields.filter((field) => isTextField(field) && getTextValue(item, field).trim() === '').length
    : 0;
  const compactEmpty = stackFields || emptyTextCount > 2;

  const slots: FieldSlot[] = [];
  if (canEdit) {
    for (const field of fields) {
      if (isTextField(field) || isFilled(field)) continue;
      // Without uploads there is nothing a file slot could do.
      if (field.type === 'file' && !uploads.canUpload) continue;
      slots.push({ key: field.id, name: field.name, type: field.type, icon: FIELD_TYPE_ICONS[field.type] });
    }
  }

  const showNotes = canEdit || hasNotes;
  const hasCells = showNotes || shownFields.length > 0;
  if (!hasCells && slots.length === 0) return null;

  const readOnlyNotes = (
    <div className="field-cell text-sm text-muted-foreground" data-width={notesWidth} data-builtin-field="notes">
      {notesLabelled && (
        <span className="block truncate text-xs font-medium text-muted-foreground/90" aria-hidden="true">{notesName}</span>
      )}
      <div role="group" aria-label={notesName} className="min-w-0">
        <FieldText value={notes} showFullText={showFullText} />
      </div>
    </div>
  );

  const cellsRow = hasCells && (
    <div className={cn(
      'field-cells-row flex flex-wrap gap-x-4 gap-y-1.5',
      stackFields && 'field-cells-row--stacked',
      !stackFields && compactEmpty && 'field-cells-row--compact-ghosts',
    )}>
      {showNotes && (canEdit ? (
        <CardTextField
          itemId={item.id}
          fieldKey="notes"
          name={notesName}
          itemTitle={item.title}
          value={notes}
          width={notesWidth}
          labelled={notesLabelled}
          showFullText={showFullText}
          compactGhost={compactEmpty}
          onChange={(value) => onUpdateRef.current?.({ notes: value })}
        />
      ) : readOnlyNotes)}
      {shownFields.map((field) => (canEdit && isTextField(field) ? (
        <CardTextField
          key={field.id}
          itemId={item.id}
          fieldKey={field.id}
          name={field.name}
          itemTitle={item.title}
          value={getTextValue(item, field)}
          width={ownCellWidth(field)}
          labelled
          restriction={fieldAudience?.(field) ?? null}
          showFullText={showFullText}
          compactGhost={compactEmpty}
          maxLength={MAX_LONGTEXT_LENGTH}
          onChange={(value) => onUpdateRef.current?.((current) => setFieldValue(current, field.id, value))}
        />
      ) : (
        <CustomFieldValue
          key={field.id}
          field={field}
          item={item}
          width={ownCellWidth(field)}
          showFullText={showFullText}
          onChange={canEdit ? (value) => onUpdateRef.current?.((current) => setFieldValue(current, field.id, value)) : undefined}
          uploads={canEdit ? uploads : undefined}
        />
      )))}
    </div>
  );

  return (
    <div className={cn('field-cells mr-4', hasCells ? 'mt-2' : 'mt-0.5')}>
      {cellsRow}
      {canEdit && (
        <FieldSlotRow
          slots={slots}
          itemTitle={item.title}
          iconOnly={compactSlots}
          onAddLink={(key, link) => appendValue(key, (current, field) => [...getLinkValues(current, field), link])}
          onPickFiles={uploads.pickFiles}
        />
      )}
      {canEdit && uploads.input}
    </div>
  );
};
