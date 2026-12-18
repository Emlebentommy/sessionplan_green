import type { ReactNode } from 'react';
import { getFileValues, getLinkValues, getTextValue, ownCellWidth, type CellWidth } from '@/lib/plan-fields';
import type { AttachmentRef, LinkValue, PlanField } from '@/types/workshop';
import { FieldText } from './InlineEditableField';
import { LinkFieldValue } from './LinkFieldValue';
import { FileFieldValue } from './FileFieldValue';
import type { FieldUploads } from './useFieldUploads';
import { FieldLockBadge } from './FieldLockBadge';

interface CustomFieldValueProps {
  field: PlanField;
  item: Parameters<typeof getTextValue>[0];
  /** Width of the cell on the card (default: the field's own, see `ownCellWidth`). */
  width?: CellWidth;
  showFullText: boolean;
  /** Without it the value is only shown. Links and files only: text is written to in CardTextField. */
  onChange?: (value: LinkValue[] | AttachmentRef[]) => void;
  /** Uploads of the card (file fields). */
  uploads?: FieldUploads;
}

/**
 * One filled own field on a card: its name as a small label above the value
 * (with a lock when the field is restricted to some people). Links and files
 * as chips (editable when `onChange` is given); text as plain formatted text
 * (read-only views and phones; editable cards use CardTextField). A cell of
 * BlockPreview's field row (`field-cell`, sized by `data-width`).
 */
export const CustomFieldValue = ({
  field,
  item,
  width = ownCellWidth(field),
  showFullText,
  onChange,
  uploads,
}: CustomFieldValueProps) => {
  let value: ReactNode;
  if (field.type === 'link') {
    value = <LinkFieldValue fieldName={field.name} links={getLinkValues(item, field)} onChange={onChange} />;
  } else if (field.type === 'file') {
    const canUpload = !!onChange && !!uploads?.canUpload;
    value = (
      <FileFieldValue
        fieldName={field.name}
        files={getFileValues(item, field)}
        pending={uploads?.pending[field.id]}
        onChange={onChange}
        onPick={canUpload ? () => uploads.pickFiles(field.id) : undefined}
        onDropFiles={canUpload ? (files) => void uploads.uploadFiles(field.id, files) : undefined}
      />
    );
  } else {
    value = <FieldText value={getTextValue(item, field)} showFullText={showFullText} />;
  }

  return (
    <div data-field-id={field.id} data-width={width} className="field-cell text-sm text-muted-foreground">
      <span className="flex min-w-0 items-center gap-1 text-xs font-medium text-muted-foreground/90">
        <span className="truncate" aria-hidden="true">{field.name}</span>
        <FieldLockBadge field={field} />
      </span>
      <div role="group" aria-label={field.name} className="min-w-0">
        {value}
      </div>
    </div>
  );
};
