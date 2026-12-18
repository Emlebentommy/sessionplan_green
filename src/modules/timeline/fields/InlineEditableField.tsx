import { cn } from '@/lib/utils';
import { parseFormatting } from '@/lib/textFormatting';

/**
 * A text field value as formatted text (read-only views, phones). Editable
 * cards write to their text fields in place with CardTextField.
 */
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
