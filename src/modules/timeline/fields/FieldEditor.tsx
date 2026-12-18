import { useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import { FormattedTextField } from '@/components/atoms/FormattedTextField';
import { Label } from '@/components/primitives/label';
import { autoLinkUrls } from '@/lib/textFormatting';
import { committedTypedText, getFileValues, getLinkValues, getTextValue, limitTypedText } from '@/lib/plan-fields';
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
  const { t } = useTranslation('fields');
  // The text when the field got the focus: leaving it unchanged commits nothing.
  const focusValueRef = useRef<string | null>(null);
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

  if (field.type === 'longtext') {
    const value = getTextValue(source, field);
    return (
      <div className={cn('space-y-2', className)} data-field-id={field.id}>
        <Label htmlFor={id}>{heading}</Label>
        <FormattedTextField
          id={id}
          value={value}
          onFocus={() => { focusValueRef.current = value; }}
          onChange={(v) => onDraft(field.id, limitTypedText(v, value))}
          onBlur={(v) => {
            const before = focusValueRef.current;
            focusValueRef.current = null;
            // A plain focus and blur changes nothing (a longer stored text stays whole).
            if (before !== null && v === before) return;
            onCommit(field.id, committedTypedText(v, autoLinkUrls));
          }}
          // „<Feldname> …“ like the notes („Notizen …“) and the cards.
          placeholder={t('inline.placeholder', { name: field.name })}
          multiline
          rows={3}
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
