/**
 * Dialog to rename a session from the overview.
 */
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/primitives/button';
import { Input } from '@/components/primitives/input';
import { Label } from '@/components/primitives/label';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/primitives/dialog';
import { TITLE_MAX_LENGTH, titleLength } from './sessionListModel';

export interface RenameSessionDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Title as shown now. */
  title: string;
  /** Called with the trimmed new title, only when it changed. */
  onRename(title: string): void;
}

export function RenameSessionDialog({ open, onOpenChange, title, onRename }: RenameSessionDialogProps) {
  const { t } = useTranslation('dashboard');
  const inputId = useId();
  const errorId = useId();
  const [value, setValue] = useState(title);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setValue(title);
    setError(null);
  }, [open, title]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const next = value.trim();
    if (!next) {
      setError(t('rename.required'));
      return;
    }
    if (titleLength(next) > TITLE_MAX_LENGTH) {
      setError(t('rename.tooLong', { max: TITLE_MAX_LENGTH }));
      return;
    }
    onOpenChange(false);
    if (next !== title) onRename(next);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={handleSubmit} noValidate className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{t('rename.title')}</DialogTitle>
            <DialogDescription>{t('rename.description')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor={inputId}>{t('rename.label')}</Label>
            <Input
              id={inputId}
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
                setError(null);
              }}
              onFocus={(event) => event.currentTarget.select()}
              autoFocus
              autoComplete="off"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
            />
            {error && <p id={errorId} className="text-sm text-destructive-text">{error}</p>}
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              {t('common.cancel')}
            </Button>
            <Button type="submit">{t('rename.submit')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
