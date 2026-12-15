/**
 * One-time offer to take over the sessions earlier versions kept in this
 * browser (before accounts). The person picks which ones become own
 * sessions; taken-over entries are removed from the device. "Verwerfen"
 * removes them all after a confirmation.
 */
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { History, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useLocale } from '@/contexts/LocaleContext';
import { Button } from '@/components/primitives/button';
import { Checkbox } from '@/components/primitives/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/primitives/dialog';
import { ConfirmDialog } from '@/modules/sidebar/atoms/ConfirmDialog';
import { describeSessionError } from './dashboardErrors';
import {
  discardLegacyLocalSessions,
  importLegacyLocalSessions,
  readLegacyLocalSessions,
  type LegacyLocalSession,
} from './legacyLocalSessions';

export interface LegacyImportBannerProps {
  /** Title as shown (translated default title). */
  displayTitle(title: string): string;
  /** Called after at least one session was created. */
  onImported(): void;
}

export function LegacyImportBanner({ displayTitle, onImported }: LegacyImportBannerProps) {
  const { t } = useTranslation('dashboard');
  const { dateLocale } = useLocale();
  const headingId = useId();
  const [sessions, setSessions] = useState<LegacyLocalSession[]>(readLegacyLocalSessions);
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set(sessions.map((session) => session.id)));
  const [pickerOpen, setPickerOpen] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);

  if (sessions.length === 0) return null;

  const isImporting = progress !== null;
  const allSelected = selected.size === sessions.length;

  const toggle = (id: string, on: boolean) =>
    setSelected((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const runImport = async () => {
    const chosen = sessions.filter((session) => selected.has(session.id));
    if (chosen.length === 0) return;
    setProgress({ done: 0, total: chosen.length });
    const result = await importLegacyLocalSessions(chosen, (done) => setProgress({ done, total: chosen.length }));
    setProgress(null);
    const imported = new Set(result.imported);
    setSessions((current) => current.filter((session) => !imported.has(session.id)));
    setSelected((current) => new Set([...current].filter((id) => !imported.has(id))));
    if (result.imported.length > 0) {
      toast.success(t('legacy.imported', { count: result.imported.length }));
      onImported();
    }
    if (result.failed.length > 0) {
      const reason = describeSessionError(result.failed[result.failed.length - 1].error, 'create', t);
      toast.error(t('legacy.failed', { count: result.failed.length }), reason ? { description: reason } : undefined);
      return;
    }
    setPickerOpen(false);
  };

  const discard = () => {
    discardLegacyLocalSessions();
    setSessions([]);
    toast.success(t('legacy.discarded'));
  };

  const formatChanged = (updatedAt: number | null) =>
    updatedAt === null ? null : new Date(updatedAt).toLocaleDateString(dateLocale, { dateStyle: 'medium' });

  return (
    <section aria-labelledby={headingId} className="rounded-lg border border-primary/30 bg-primary/5 p-4 sm:p-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <History className="hidden h-5 w-5 shrink-0 text-primary-text sm:mt-0.5 sm:block" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <h2 id={headingId} className="font-semibold">{t('legacy.title')}</h2>
          <p className="text-sm text-muted-foreground">{t('legacy.text', { count: sessions.length })}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button size="sm" onClick={() => setPickerOpen(true)}>{t('legacy.choose')}</Button>
          <Button size="sm" variant="ghost" onClick={() => setConfirmDiscard(true)}>{t('legacy.discard')}</Button>
        </div>
      </div>

      <Dialog open={pickerOpen} onOpenChange={(open) => !isImporting && setPickerOpen(open)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('legacy.dialogTitle')}</DialogTitle>
            <DialogDescription>{t('legacy.dialogText')}</DialogDescription>
          </DialogHeader>

          <div className="flex items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">{t('legacy.selectedCount', { count: selected.size, total: sessions.length })}</span>
            <Button
              variant="link"
              size="sm"
              className="h-auto px-0"
              disabled={isImporting}
              onClick={() => setSelected(allSelected ? new Set() : new Set(sessions.map((session) => session.id)))}
            >
              {allSelected ? t('legacy.selectNone') : t('legacy.selectAll')}
            </Button>
          </div>

          <ul aria-label={t('legacy.listLabel')} className="max-h-[45vh] divide-y overflow-y-auto rounded-md border">
            {sessions.map((session) => {
              const checkboxId = `legacy-${session.id}`;
              const changed = formatChanged(session.updatedAt);
              return (
                <li key={session.id} className="flex items-start gap-3 p-3">
                  <Checkbox
                    id={checkboxId}
                    className="mt-0.5"
                    checked={selected.has(session.id)}
                    disabled={isImporting}
                    onCheckedChange={(checked) => toggle(session.id, checked === true)}
                  />
                  <label htmlFor={checkboxId} className="min-w-0 flex-1 cursor-pointer">
                    <span className="block break-words text-sm font-medium">{displayTitle(session.title) || t('legacy.untitled')}</span>
                    <span className="block text-xs text-muted-foreground">
                      {t('row.items', { count: session.itemCount })}
                      {changed && <> · {t('legacy.changedOn', { date: changed })}</>}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>

          {isImporting && (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              {t('legacy.progress', { done: progress.done, total: progress.total })}
            </p>
          )}

          <DialogFooter className="gap-2 sm:gap-0">
            <Button variant="outline" disabled={isImporting} onClick={() => setPickerOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button disabled={isImporting || selected.size === 0} onClick={() => void runImport()}>
              {t('legacy.import', { count: selected.size })}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title={t('legacy.discardTitle')}
        description={t('legacy.discardText', { count: sessions.length })}
        confirmLabel={t('legacy.discardConfirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={discard}
      />
    </section>
  );
}
