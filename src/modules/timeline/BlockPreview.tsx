/**
 * BlockPreview — The fields of an item on its card: notes, material and the
 * plan's own fields, the same for blocks, groups, breakouts and blocks in rooms.
 *
 * - One wrapping row of cells, in panel order: notes, material (only when it
 *   is switched on for the plan), then the filled own fields, each with its
 *   name as a small label. Each cell has a width (`data-width`, see
 *   `ownCellWidth` / `builtinCellWidths`): content, full, half or third. The
 *   root is a CSS container: halves and thirds stand side by side on wide
 *   cards and below each other on narrow ones (phones, nested cards, print;
 *   `src/index.css`). Narrow rooms (`stackFields`) always use one column.
 * - Below (editable cards only): the empty fields as field-like slots
 *   ("Notizen…", "Material…", "<Feldname>…"). The row always keeps its place
 *   and only fades in on hover anywhere over the card or on keyboard focus in
 *   it (`group/item` on the card), so nothing moves under the pointer. A text
 *   slot puts the cursor into its field, a link slot opens the link form, a
 *   file slot the file picker.
 *
 * Filled fields are edited where they are clicked. Read-only views and phones
 * show only filled fields (phones edit everything in the details drawer).
 * Material that is switched off is neither shown nor offered; its values stay.
 */
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Package } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useIsMobile } from '@/hooks/use-mobile';
import { usePlannerReadOnly } from '@/modules/planner/plannerReadOnly';
import { usePlanFields } from '@/modules/planner/planFields';
import {
  builtinCellWidths,
  getFieldValue,
  getFileValues,
  getLinkValues,
  hasFieldValue,
  ownCellWidth,
  setFieldValue,
} from '@/lib/plan-fields';
import type { FieldValue, ItemUpdate, PlanField, WorkshopItem } from '@/types/workshop';
import { FieldText, InlineEditableField } from './fields/InlineEditableField';
import { CustomFieldValue } from './fields/CustomFieldValue';
import { FieldSlotRow, type FieldSlot } from './fields/FieldSlotRow';
import { BUILTIN_FIELD_ICONS, FIELD_TYPE_ICONS } from './fields/fieldIcons';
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

export const BlockPreview = ({
  item,
  showFullText = false,
  stackFields = false,
  compactSlots = false,
  onUpdate,
}: BlockPreviewProps) => {
  const isMobile = useIsMobile();
  const readOnly = usePlannerReadOnly();
  const { fields, builtins } = usePlanFields();
  const materialEnabled = builtins.material.enabled;
  const canEdit = !!onUpdate && !isMobile && !readOnly;
  const { t } = useTranslation(['fields', 'common']);
  // The field being edited (opened from its slot or its value): it stays shown while it is
  // emptied, so the editor keeps its place; null once the editor closes.
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const closeActive = (key: string) => () => setActiveKey((current) => (current === key ? null : current));

  // Uploads and added links finish later: they are applied as functions of the item as it is
  // then (ItemUpdate), so several finishing before the next render all stay.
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
  // Material switched off: not shown and not offered, as if empty (the value stays in the item).
  const material = materialEnabled ? item.material || '' : '';
  const notesActive = !!notes || (canEdit && activeKey === 'notes');
  const materialActive = materialEnabled && (!!material || (canEdit && activeKey === 'material'));
  const notesName = t('common:dialog.notes');
  const materialName = t('common:dialog.material');

  const filledFields = fields.filter((field) =>
    hasFieldValue(getFieldValue(item, field)) ||
    (canEdit && activeKey === field.id && (field.type === 'text' || field.type === 'longtext')) ||
    (uploads.pending[field.id]?.length ?? 0) > 0,
  );

  const slots: FieldSlot[] = [];
  if (canEdit) {
    if (!notesActive) slots.push({ key: 'notes', name: notesName, type: 'longtext', icon: BUILTIN_FIELD_ICONS.notes });
    if (materialEnabled && !materialActive) slots.push({ key: 'material', name: materialName, type: 'longtext', icon: BUILTIN_FIELD_ICONS.material });
    for (const field of fields) {
      if (filledFields.includes(field)) continue;
      // Without uploads there is nothing a file slot could do.
      if (field.type === 'file' && !uploads.canUpload) continue;
      slots.push({ key: field.id, name: field.name, type: field.type, icon: FIELD_TYPE_ICONS[field.type] });
    }
  }

  const hasCells = notesActive || materialActive || filledFields.length > 0;
  if (!hasCells && slots.length === 0) return null;

  const builtinWidths = builtinCellWidths(
    { shown: notesActive, width: builtins.notes.width },
    { shown: materialActive, width: builtins.material.width },
  );
  // Automatic material stands at the end of its cell, except in narrow rooms (one column).
  const materialAlign = builtinWidths.materialAlignEnd && !stackFields ? 'right' : 'left';

  const notesField = canEdit ? (
    <InlineEditableField
      value={notes}
      onChange={(v) => onUpdate!({ notes: v })}
      showFullText={showFullText}
      multiline
      startFocused={activeKey === 'notes'}
      onEditStart={() => setActiveKey('notes')}
      onBlur={closeActive('notes')}
      label={notesName}
    />
  ) : (
    <FieldText value={notes} showFullText={showFullText} />
  );

  const materialField = (align: 'left' | 'right') => (
    <div className={cn('field-cell-material flex items-start gap-1.5', align === 'right' && 'justify-end text-right')}>
      {!!material && isMobile && <Package className="h-3.5 w-3.5 mt-1 shrink-0" aria-hidden="true" />}
      {canEdit ? (
        <InlineEditableField
          value={material}
          onChange={(v) => onUpdate!({ material: v })}
          showFullText={showFullText}
          multiline
          startFocused={activeKey === 'material'}
          onEditStart={() => setActiveKey('material')}
          onBlur={closeActive('material')}
          align={align}
          label={materialName}
        />
      ) : (
        <FieldText value={material} showFullText={showFullText} />
      )}
      {!!material && !isMobile && <Package className="h-3.5 w-3.5 mt-1 -mr-1.5 ml-1 shrink-0" aria-hidden="true" />}
    </div>
  );

  const cellsRow = hasCells && (
    <div className={cn('field-cells-row flex gap-x-4 gap-y-1.5', stackFields ? 'flex-col' : 'flex-wrap')}>
      {notesActive && (
        <div className="field-cell text-sm text-muted-foreground" data-width={builtinWidths.notes} data-builtin-field="notes">
          {notesField}
        </div>
      )}
      {materialActive && (
        <div
          className="field-cell text-sm text-muted-foreground"
          data-width={builtinWidths.material}
          data-builtin-field="material"
          data-align={materialAlign === 'right' ? 'end' : undefined}
        >
          {materialField(materialAlign)}
        </div>
      )}
      {filledFields.map((field) => (
        <CustomFieldValue
          key={field.id}
          field={field}
          item={item}
          width={ownCellWidth(field)}
          showFullText={showFullText}
          onChange={canEdit ? (value) => onUpdate!(setFieldValue(item, field.id, value)) : undefined}
          startFocused={activeKey === field.id}
          onEditStart={() => setActiveKey(field.id)}
          onEditEnd={closeActive(field.id)}
          uploads={canEdit ? uploads : undefined}
        />
      ))}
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
          onActivateText={setActiveKey}
          onAddLink={(key, link) => appendValue(key, (current, field) => [...getLinkValues(current, field), link])}
          onPickFiles={uploads.pickFiles}
        />
      )}
      {canEdit && uploads.input}
    </div>
  );
};
