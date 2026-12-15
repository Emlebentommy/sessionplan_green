import { cn } from '@/lib/utils';
import { parseFormatting } from '@/lib/textFormatting';
import { FormattedTextField } from '@/components/atoms/FormattedTextField';
import { EditableFieldPencil } from '@/components/atoms/EditableFieldPencil';
import { useClickToEdit } from '@/hooks/useClickToEdit';

interface InlineEditableFieldProps {
  value: string;
  onChange: (value: string) => void;
  showFullText: boolean;
  multiline?: boolean;
  /** Opens with the editor focused (a field slot was clicked). */
  startFocused?: boolean;
  align?: 'left' | 'right';
  /** Accessible name of the editor (the field's name). */
  label?: string;
  /** The editor opened from a click on the value (the caller keeps the field shown while it is emptied). */
  onEditStart?: () => void;
  /** The editor closed. */
  onBlur?: (value: string) => void;
}

/**
 * A field value on a card that turns into its editor where it is clicked
 * (caret at the click point, or the selected text kept). Used by the notes,
 * material and the text fields of a plan on all cards.
 */
export const InlineEditableField = ({
  value,
  onChange,
  showFullText,
  multiline = false,
  startFocused = false,
  align = 'left',
  label,
  onEditStart,
  onBlur,
}: InlineEditableFieldProps) => {
  const {
    previewRef,
    editing,
    startEditing,
    stopEditing,
    caretPoint,
    initialSelection,
  } = useClickToEdit<HTMLParagraphElement>({ value, initiallyEditing: startFocused });

  if (!editing) {
    return (
      <p
        ref={previewRef}
        className={cn(
          'editable-field editable-field-no-fill cursor-text px-1 -mx-1',
          // Clamped on screen when the planner says so; paper always gets the full text.
          showFullText ? 'whitespace-pre-wrap break-words' : 'line-clamp-2 print:line-clamp-none print:whitespace-pre-wrap',
          align === 'right' && 'text-right',
        )}
        onClick={(e) => {
          e.stopPropagation();
          onEditStart?.();
          startEditing(e);
        }}
      >
        {/* Pencil cue: before the text when right-aligned, after it when
            left-aligned, so its reserved space always lands in whitespace and
            the text itself never shifts. */}
        {align === 'right' && <EditableFieldPencil className="mr-1" />}
        {parseFormatting(value)}
        {align !== 'right' && <EditableFieldPencil className="ml-1" />}
      </p>
    );
  }

  return (
    <FormattedTextField
      value={value}
      onChange={onChange}
      onBlur={(v) => {
        stopEditing();
        onBlur?.(v);
      }}
      multiline={multiline}
      autoGrow
      autoFocus
      toolbarSize="xs"
      align={align}
      initialCaretPoint={caretPoint}
      initialSelection={initialSelection}
      className="w-full"
      dataAttributes={label ? { 'aria-label': label } : undefined}
    />
  );
};

/** A field value as plain text (read-only views, phones). */
export const FieldText = ({ value, showFullText, className }: { value: string; showFullText: boolean; className?: string }) => (
  <p
    className={cn(
      showFullText ? 'whitespace-pre-wrap break-words' : 'line-clamp-2 print:line-clamp-none print:whitespace-pre-wrap',
      className,
    )}
  >
    {parseFormatting(value)}
  </p>
);
