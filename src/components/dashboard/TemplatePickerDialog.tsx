/**
 * Picks a session template from the personal library; the choice becomes a
 * new session (the caller creates and opens it).
 */
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ChevronRight, LayoutTemplate, Loader2 } from 'lucide-react';
import { useLibrary } from '@/contexts/LibraryContext';
import { settingsPath } from '@/lib/routes';
import { planStats } from '@/lib/workshopServer';
import { formatDuration, type WorkshopTemplate } from '@/lib/workshopStorage';
import { Button } from '@/components/primitives/button';
import { Skeleton } from '@/components/primitives/skeleton';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/primitives/dialog';

export interface TemplatePickerDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** Creates the session; the page navigates away once it exists. */
  onPick(template: WorkshopTemplate): Promise<void>;
  /** A session is being created (from here or elsewhere). */
  isCreating: boolean;
}

export function TemplatePickerDialog({ open, onOpenChange, onPick, isCreating }: TemplatePickerDialogProps) {
  const { t } = useTranslation('dashboard');
  const { t: tCommon } = useTranslation('common');
  const { templates, status, refreshAll } = useLibrary();
  const [pickedId, setPickedId] = useState<string | null>(null);

  // Templates may have been saved on another device since the library was loaded.
  const refreshRef = useRef(refreshAll);
  refreshRef.current = refreshAll;
  useEffect(() => {
    if (open) void refreshRef.current();
  }, [open]);

  const pick = async (template: WorkshopTemplate) => {
    setPickedId(template.id);
    try {
      await onPick(template);
    } finally {
      setPickedId(null);
    }
  };

  const showSkeleton = templates.length === 0 && (status === 'loading' || status === 'idle');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('templates.title')}</DialogTitle>
          <DialogDescription>{t('templates.description')}</DialogDescription>
        </DialogHeader>

        {showSkeleton && (
          <div role="status">
            <span className="sr-only">{t('templates.loading')}</span>
            <div aria-hidden="true" className="space-y-2">
              {[0, 1, 2].map((index) => <Skeleton key={index} className="h-14 w-full" />)}
            </div>
          </div>
        )}

        {status === 'error' && templates.length === 0 && (
          <div role="alert" className="space-y-3 text-sm">
            <p className="text-muted-foreground">{t('templates.loadFailed')}</p>
            <Button variant="outline" size="sm" onClick={() => void refreshAll()}>{t('errors.retry')}</Button>
          </div>
        )}

        {status === 'ready' && templates.length === 0 && (
          <div className="space-y-3 text-sm text-muted-foreground">
            <p>{t('templates.empty')}</p>
            <Link to={settingsPath('library')} className="ui-focus inline-flex font-medium text-primary-text underline-offset-4 hover:underline">
              {t('templates.manage')}
            </Link>
          </div>
        )}

        {templates.length > 0 && (
          <ul aria-label={t('templates.listLabel')} className="-mx-1 max-h-[55vh] space-y-1 overflow-y-auto px-1 py-0.5">
            {templates.map((template) => {
              const stats = planStats(template.data);
              const isPicked = pickedId === template.id;
              return (
                <li key={template.id}>
                  <button
                    type="button"
                    onClick={() => void pick(template)}
                    disabled={isCreating}
                    aria-busy={isPicked || undefined}
                    className="ui-focus flex w-full items-center gap-3 rounded-md border bg-card p-3 text-left transition-colors hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    <LayoutTemplate className="h-5 w-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{template.name}</span>
                      <span className="block text-xs text-muted-foreground">
                        {t('row.items', { count: stats.itemCount })}
                        {stats.totalDuration > 0 && <> · {formatDuration(stats.totalDuration, tCommon)}</>}
                      </span>
                    </span>
                    {isPicked
                      ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
                      : <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
