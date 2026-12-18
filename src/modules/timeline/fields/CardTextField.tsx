/**
 * CardTextField — A text field on an editable card (the notes or an own text
 * field), written to right where it is: no slot, no dialog.
 *
 * Three states (`data-field-state`):
 * - `ghost`: empty and not focused. The real editor with the placeholder
 *   „Notizen …“ / „<Feldname> …“, in its cell at its width. Invisible until
 *   the card is hovered or has the focus (index.css), but it keeps its space,
 *   so nothing moves under the pointer; always shown on touch screens. One
 *   click, tap or Tab puts the caret in.
 * - `editing`: the editor has the focus. A field that started empty stays the
 *   same textarea (no remount while typing) and shows no label until it loses
 *   the focus, so nothing moves under the caret.
 * - `preview`: filled and not focused. The formatted text (links clickable,
 *   2-line clamp when „Beschreibungen kürzen“ is on) with its label. A click
 *   opens the editor with the caret at the click point; it is a tab stop too,
 *   focusing it opens the editor with the caret at the end.
 *
 * Clicks inside never open the details dialog. Typing is one undo step per
 * burst (plannerTextBurst). A value of only whitespace is stored as empty
 * when the field loses the focus. `data-inline-text` marks the editor and the
 * preview as text input for the planner's shortcuts (Esc leaves the field,
 * Space, Enter and letters are text); `data-untouched` lets Ctrl+Z / Ctrl+Y
 * reach the planner's undo while nothing was typed since the focus.
 */
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Lock } from 'lucide-react';
import { cn } from '@/lib/utils';
import { parseFormatting } from '@/lib/textFormatting';
import type { CellWidth } from '@/lib/plan-fields';
import { FormattedTextField } from '@/components/atoms/FormattedTextField';
import { EditableFieldPencil } from '@/components/atoms/EditableFieldPencil';
import { useClickToEdit } from '@/hooks/useClickToEdit';
import { usePlannerTextBurst } from '@/modules/planner/plannerTextBurst';

export type CardTextFieldState = 'ghost' | 'editing' | 'preview';

interface CardTextFieldProps {
  itemId: string;
  /** `notes` or the own field's ID (undo burst, data attribute). */
  fieldKey: string;
  /** The field's name: label, placeholder and accessible name. */
  name: string;
  /** The item's title: part of the accessible name („Notizen – „Begrüßung““), so a list of form fields tells the cards apart. */
  itemTitle?: string;
  value: string;
  width: CellWidth;
  /** Show the name as a small label above a filled value. */
  labelled: boolean;
  /** Who may read the field, when it is restricted (`fieldAudience`); null otherwise. */
  restriction?: string | null;
  showFullText: boolean;
  /** Narrow rooms: an empty field is a short placeholder that shares a line. */
  compactGhost?: boolean;
  maxLength?: number;
  onChange: (value: string) => void;
}

export const CardTextField = ({
  itemId,
  fieldKey,
  name,
  itemTitle = '',
  value,
  width,
  labelled,
  restriction = null,
  showFullText,
  compactGhost = false,
  maxLength,
  onChange,
}: CardTextFieldProps) => {
  const { t } = useTranslation('fields');
  const burst = usePlannerTextBurst();
  const descriptionId = useId();
  const [focused, setFocused] = useState(false);
  // Whether the field was empty when it got the focus (no label while it is typed into).
  const [startedEmpty, setStartedEmpty] = useState(false);
  // Nothing typed since the focus: Ctrl+Z reaches the planner's undo.
  const [touched, setTouched] = useState(false);
  const pointerRef = useRef(false);
  const {
    previewRef,
    editing,
    startEditing,
    startEditingAt,
    stopEditing,
    caretPoint,
    initialSelection,
  } = useClickToEdit<HTMLParagraphElement>({ value });

  const filled = value.trim() !== '';
  const state: CardTextFieldState = focused || editing ? 'editing' : filled ? 'preview' : 'ghost';
  const showLabel = labelled && (state === 'preview' || (state === 'editing' && !startedEmpty));
  const describedBy = restriction ? descriptionId : undefined;
  const accessibleName = itemTitle.trim() !== '' ? t('inline.fieldLabel', { field: name, title: itemTitle.trim() }) : name;

  const handleFocus = () => {
    setFocused(true);
    setTouched(false);
    setStartedEmpty(!filled && !editing);
    burst.begin(itemId, fieldKey);
  };
  const handleBlur = (current: string) => {
    // Only spaces or line breaks: stored as empty, the field shows its placeholder again.
    if (current !== '' && current.trim() === '') onChange('');
    burst.end();
    setFocused(false);
    stopEditing();
  };
  const handleChange = (next: string) => {
    setTouched(true);
    onChange(next);
  };
  const openAtEnd = () => startEditingAt({ start: value.length, end: value.length });

  const handlePreviewKeyDown = (event: KeyboardEvent<HTMLParagraphElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.currentTarget.blur();
      return;
    }
    // Enter or a character: into the editor (the character itself is not typed).
    if (event.key === 'Enter' || (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey)) {
      event.preventDefault();
      openAtEnd();
    }
  };

  const lock = restriction ? (
    <Lock className="h-3 w-3 shrink-0" aria-hidden="true" data-field-lock="" />
  ) : null;

  return (
    <div
      className={cn(
        'field-cell card-text-field text-sm text-muted-foreground',
        compactGhost && 'card-text-field--compact',
      )}
      data-width={width}
      data-field-state={state}
      // No label shown (empty, or typed into from empty): beside a labelled cell it starts on the text line (index.css).
      data-unlabelled={labelled && !showLabel ? '' : undefined}
      // A short placeholder (many empty fields): it keeps that size while it is typed into from empty, so
      // nothing moves under the pointer that put the cursor in (index.css).
      data-compact={compactGhost && (state === 'ghost' || (state === 'editing' && startedEmpty)) ? '' : undefined}
      {...(fieldKey === 'notes' ? { 'data-builtin-field': 'notes' } : { 'data-field-id': fieldKey })}
      // The card opens the details dialog on click; not from inside a field.
      onClick={(event) => event.stopPropagation()}
    >
      {showLabel && (
        <span className="card-text-field-label flex min-w-0 items-center gap-1 text-xs font-medium text-muted-foreground/90" title={restriction ?? undefined}>
          <span className="truncate" aria-hidden="true">{name}</span>
          {lock}
        </span>
      )}
      {state === 'preview' ? (
        <p
          ref={previewRef}
          role="textbox"
          tabIndex={0}
          aria-multiline="true"
          aria-label={accessibleName}
          aria-describedby={describedBy}
          data-inline-text=""
          className={cn(
            'editable-field editable-field-no-fill cursor-text px-1 -mx-1',
            // Clamped on screen when the planner says so; paper always gets the full text.
            showFullText ? 'whitespace-pre-wrap break-words' : 'line-clamp-2 print:line-clamp-none print:whitespace-pre-wrap',
          )}
          onPointerDown={() => { pointerRef.current = true; }}
          onBlur={() => { pointerRef.current = false; }}
          onFocus={() => {
            // A click opens the editor at the click point (onClick); the keyboard at the end.
            if (pointerRef.current) {
              pointerRef.current = false;
              return;
            }
            openAtEnd();
          }}
          onClick={(event) => {
            pointerRef.current = false;
            startEditing(event);
          }}
          onKeyDown={handlePreviewKeyDown}
        >
          {parseFormatting(value)}
          <EditableFieldPencil className="ml-1" />
        </p>
      ) : (
        <div className={cn('card-text-field-editor relative', !showLabel && restriction && 'flex items-start gap-1')}>
          {/* A restricted field without its label (empty, or typed into from empty) shows the lock before the text. */}
          {!showLabel && restriction && (
            <span className="mt-1 inline-flex" title={restriction}>{lock}</span>
          )}
          <FormattedTextField
            value={value}
            onChange={handleChange}
            onFocus={handleFocus}
            onBlur={handleBlur}
            placeholder={t('inline.placeholder', { name })}
            multiline
            autoGrow
            // Opened from the preview: focus it (an empty field is focused by the click itself).
            autoFocus={editing}
            maxLength={maxLength}
            toolbarSize="xs"
            initialCaretPoint={caretPoint}
            initialSelection={initialSelection}
            className="min-w-0 flex-1"
            dataAttributes={{
              'aria-label': accessibleName,
              'data-inline-text': '',
              ...(describedBy && { 'aria-describedby': describedBy }),
              ...(focused && !touched && { 'data-untouched': '' }),
            }}
          />
        </div>
      )}
      {restriction && <span id={descriptionId} className="sr-only">{restriction}</span>}
    </div>
  );
};
