import { useId } from 'react';
import { cn } from '@/lib/utils';
import { FormattedTextField } from '@/components/atoms/FormattedTextField';
import { Label } from '@/components/primitives/label';
import { autoLinkUrls } from '@/lib/textFormatting';
import { getFileValues, getLinkValues, getTextValue, MAX_LONGTEXT_LENGTH, MAX_TEXT_LENGTH } from '@/lib/plan-fields';
import type { FieldValue, PlanField } from '@/types/workshop';
import { FIELD_TYPE_ICONS } from './fieldIcons';
import { FileFieldValue } from './FileFieldValue';
import { LinkFieldValue } from './LinkFieldValue';
import type { FieldUploads } from './useFieldUploads';
import { FieldLockBadge } from './FieldLockBadge';

interface FieldEditorProps {
  field: PlanField;
  /** The values of the form (`formData.fieldValues`). */
  values: Record<string, FieldValue> | undefined;
  /** While typing: the form only (the drawer saves on leaving the field). */
  onDraft: (fieldId: string, value: FieldValue | undefined) => void;
  /** A finished change: the form, and in the drawer straight into the plan. */
  onCommit: (fieldId: string, value: FieldValue | undefined) => void;
  uploads: FieldUploads;
  /** Classes of the editor's root, e.g. its column span in the details grid. */
  className?: string;
}

/**
 * One own field in the details dialog: text and longer text as formatted text
 * fields (links typed into longer text become links when leaving it), links
 * and files as chips with add/remove. Uploads start right away; a file
 * removed or a dialog cancelled leaves the stored file to the server's
 * clean-up.
 */
export const FieldEditor = ({ field, values, onDraft, onCommit, uploads, className }: FieldEditorProps) => {
  const id = useId();
  const source = { fieldValues: values };
  const Icon = FIELD_TYPE_ICONS[field.type];
  // A restricted field names who may read it (as text: touch devices have no tooltips).
  const heading = (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <Icon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
      {field.name}
      <FieldLockBadge field={field} showText />
    </span>
  );

  if (field.type === 'text' || field.type === 'longtext') {
    const max = field.type === 'text' ? MAX_TEXT_LENGTH : MAX_LONGTEXT_LENGTH;
    return (
      <div className={cn('space-y-2', className)} data-field-id={field.id}>
        <Label htmlFor={id}>{heading}</Label>
        <FormattedTextField
          id={id}
          value={getTextValue(source, field)}
          onChange={(v) => onDraft(field.id, v.slice(0, max))}
          onBlur={(v) => onCommit(field.id, (field.type === 'longtext' ? autoLinkUrls(v) : v).slice(0, max))}
          multiline={field.type === 'longtext'}
          rows={field.type === 'longtext' ? 3 : 1}
          toolbarSize="sm"
        />
      </div>
    );
  }

  if (field.type === 'link') {
    return (
      <div className={cn('space-y-2', className)} data-field-id={field.id}>
        <p className="text-sm font-medium leading-none">{heading}</p>
        <LinkFieldValue
          fieldName={field.name}
          links={getLinkValues(source, field)}
          onChange={(links) => onCommit(field.id, links)}
        />
      </div>
    );
  }

  return (
    <div className={cn('space-y-2', className)} data-field-id={field.id}>
      <p className="text-sm font-medium leading-none">{heading}</p>
      <FileFieldValue
        fieldName={field.name}
        files={getFileValues(source, field)}
        pending={uploads.pending[field.id]}
        onChange={(files) => onCommit(field.id, files)}
        onPick={uploads.canUpload ? () => uploads.pickFiles(field.id) : undefined}
        onDropFiles={uploads.canUpload ? (files) => void uploads.uploadFiles(field.id, files) : undefined}
      />
    </div>
  );
};
