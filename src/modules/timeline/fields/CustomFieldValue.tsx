import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { getFileValues, getLinkValues, getTextValue } from '@/lib/plan-fields';
import type { AttachmentRef, LinkValue, PlanField } from '@/types/workshop';
import { FieldText, InlineEditableField } from './InlineEditableField';
import { LinkFieldValue } from './LinkFieldValue';
import { FileFieldValue } from './FileFieldValue';
import type { FieldUploads } from './useFieldUploads';

interface CustomFieldValueProps {
  field: PlanField;
  item: Parameters<typeof getTextValue>[0];
  showFullText: boolean;
  /** Without it the value is only shown. */
  onChange?: (value: string | LinkValue[] | AttachmentRef[]) => void;
  /** Text field opened from its slot: the editor starts focused. */
  startFocused?: boolean;
  /** The text editor opened from a click on the value. */
  onEditStart?: () => void;
  /** The text editor closed (the slot may take over again when it is empty). */
  onEditEnd?: () => void;
  /** Uploads of the card (file fields). */
  uploads?: FieldUploads;
}

/**
 * One filled own field on a card: its name as a small label above the value.
 * Text is edited in place like the notes; links and files as chips.
 */
export const CustomFieldValue = ({
  field,
  item,
  showFullText,
  onChange,
  startFocused = false,
  onEditStart,
  onEditEnd,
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
  } else if (onChange) {
    value = (
      <InlineEditableField
        value={getTextValue(item, field)}
        onChange={onChange}
        showFullText={showFullText}
        multiline={field.type === 'longtext'}
        startFocused={startFocused}
        onEditStart={onEditStart}
        onBlur={onEditEnd}
        label={field.name}
      />
    );
  } else {
    value = <FieldText value={getTextValue(item, field)} showFullText={showFullText} />;
  }

  return (
    <div
      data-field-id={field.id}
      className={cn('min-w-0 max-w-full text-sm text-muted-foreground', field.type === 'longtext' && 'basis-full')}
    >
      <span className="block truncate text-xs font-medium text-muted-foreground/90" aria-hidden="true">
        {field.name}
      </span>
      <div role="group" aria-label={field.name} className="min-w-0">
        {value}
      </div>
    </div>
  );
};
