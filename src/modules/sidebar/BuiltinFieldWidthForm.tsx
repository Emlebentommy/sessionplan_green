import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { cn } from '@/lib/utils';
import { fieldWidthChoice, type FieldWidthChoice } from '@/lib/plan-fields';
import type { FieldWidth } from '@/types/workshop';
import { FieldWidthPicker } from '@/modules/timeline/fields/FieldWidthPicker';

interface BuiltinFieldWidthFormProps {
  /** Accessible name of the form, e.g. "Breite von „Notizen“ ändern". */
  label: string;
  /** The field's name, shown above the choice ("Notizen"). */
  name: string;
  initialWidth?: FieldWidth;
  onSubmit: (width: FieldWidthChoice) => void;
  onCancel: () => void;
  className?: string;
}

/**
 * The width of notes or material (they have no name or type to change).
 * Escape cancels; saving an unchanged width just closes the form.
 */
export const BuiltinFieldWidthForm = ({ label, name, initialWidth, onSubmit, onCancel, className }: BuiltinFieldWidthFormProps) => {
  const { t } = useTranslation(['fields', 'common']);
  const initial = fieldWidthChoice(initialWidth);
  const [width, setWidth] = useState<FieldWidthChoice>(initial);
  const rootRef = useRef<HTMLDivElement>(null);

  // Focus the chosen option, so arrow keys change the width right away.
  useEffect(() => {
    const timer = setTimeout(() => rootRef.current?.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus(), 0);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div
      ref={rootRef}
      role="group"
      aria-label={label}
      className={cn('space-y-2 rounded-lg border border-border/60 bg-muted/60 p-2.5', className)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          e.preventDefault();
          onCancel();
        }
      }}
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium">{name}</span>
        <Button
          variant="plain"
          size="none"
          type="button"
          onClick={onCancel}
          title={t('actions.cancel')}
          aria-label={t('actions.cancel')}
          className="rounded text-muted-foreground transition-colors hover:bg-muted-foreground/10 hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>
      <FieldWidthPicker value={width} onChange={setWidth} />
      <div className="flex justify-end">
        <Button
          type="button"
          size="sm"
          className="h-7 px-2"
          onClick={() => (width === initial ? onCancel() : onSubmit(width))}
        >
          {t('common:dialog.save')}
        </Button>
      </div>
    </div>
  );
};
