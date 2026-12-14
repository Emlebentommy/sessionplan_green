/**
 * ShareDialog — Sharing and exporting a session: a dialog on desktop, a
 * drawer on phones.
 *
 * This version offers the snapshot link (the current state inside the link,
 * no login needed) and the exports. Sharing with people and the public and
 * edit links build on this interface (see FRONTEND_PLAN, package C).
 * Used by: WorkshopPlanner (with the open plan), the dashboard (loads the plan).
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Braces, FileSpreadsheet, Loader2, Printer, RotateCw } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/primitives/dialog';
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from '@/components/primitives/drawer';
import { useIsMobile } from '@/hooks/use-mobile';
import { useCopiedState } from '@/hooks/useCopiedState';
import { usePlanExports } from '@/hooks/usePlanExports';
import { useLocale } from '@/contexts/LocaleContext';
import { getSession } from '@/lib/api/sessions';
import { getDayParamValue } from '@/lib/workshop-days';
import { buildSnapshotUrl } from '@/lib/workshopUrl';
import { withoutNegativeDurations } from '@/lib/workshopUtils';
import type { SessionPermission } from '@/lib/api/types';
import type { WorkshopData } from '@/types/workshop';
import { CopyButton } from './CopyButton';

export interface ShareDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  sessionId: string;
  title: string;
  permission: SessionPermission;
  /** The plan as shown; absent (dashboard) → the dialog loads the session itself. */
  plan?: WorkshopData;
  /** Day a snapshot link of a multi-day plan opens with. */
  activeDayId?: string;
  /** Default: download `plan` as JSON. */
  onExportJson?(): void;
  /** Default: download `plan` as CSV. */
  onExportCsv?(): void;
  /** Reports changed sharing settings (people, public and edit link) to the caller. */
  onSharingChanged?(state: { isPublic: boolean; hasEditLink: boolean; shareCount: number }): void;
}

type LoadState = { status: 'idle' | 'loading' | 'error' } | { status: 'ready'; plan: WorkshopData };

/** Loads the plan when the caller has none at hand (dashboard). */
const useDialogPlan = (open: boolean, sessionId: string, plan: WorkshopData | undefined) => {
  const [state, setState] = useState<LoadState>({ status: 'idle' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open || plan) return;
    let cancelled = false;
    setState({ status: 'loading' });
    getSession(sessionId, { retries: 1 }).then(
      (session) => {
        if (!cancelled) setState({ status: 'ready', plan: withoutNegativeDurations(session.data) });
      },
      () => {
        if (!cancelled) setState({ status: 'error' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [open, sessionId, plan, attempt]);

  return {
    plan: plan ?? (state.status === 'ready' ? state.plan : undefined),
    isLoading: !plan && (state.status === 'loading' || state.status === 'idle'),
    hasError: !plan && state.status === 'error',
    retry: () => setAttempt((value) => value + 1),
  };
};

/** "Stand: 24.11.2026 14:32 Uhr" — the date is left out for today. */
const formatStand = (lastModified: string, dateLocale: string, t: (key: string, options?: Record<string, string>) => string) => {
  const date = new Date(lastModified);
  if (Number.isNaN(date.getTime())) return null;
  const isToday = date.toDateString() === new Date().toDateString();
  const day = isToday ? '' : `${date.toLocaleDateString(dateLocale, { day: '2-digit', month: '2-digit', year: 'numeric' })} `;
  const time = t('planner.sharedAtTime', { time: date.toLocaleTimeString(dateLocale, { hour: '2-digit', minute: '2-digit' }) });
  return `${t('planner.sharedAt')} ${day}${time}`;
};

const Section = ({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) => (
  <section className="space-y-2">
    <h3 className="text-sm font-medium">
      {title}
      {aside && <span className="ml-2 text-xs font-normal text-muted-foreground">{aside}</span>}
    </h3>
    {children}
  </section>
);

interface ShareDialogBodyProps extends Pick<ShareDialogProps, 'activeDayId' | 'onExportJson' | 'onExportCsv'> {
  plan: WorkshopData | undefined;
  /** The plan is the one open in the planner: printing prints it. */
  canPrint: boolean;
  isLoading: boolean;
  hasError: boolean;
  onRetry: () => void;
}

const ShareDialogBody = ({ plan, activeDayId, onExportJson, onExportCsv, canPrint, isLoading, hasError, onRetry }: ShareDialogBodyProps) => {
  const { t } = useTranslation('common');
  const { dateLocale } = useLocale();
  const { exportJson, exportCsv } = usePlanExports();
  const [copied, triggerCopied, resetCopied] = useCopiedState();

  if (hasError) {
    return (
      <div role="alert" className="space-y-3 text-sm">
        <p className="text-destructive-text">{t('planner.shareDialog.loadFailed')}</p>
        <Button variant="outline" size="sm" className="gap-2" onClick={onRetry}>
          <RotateCw className="h-4 w-4" />
          {t('errors.retry')}
        </Button>
      </div>
    );
  }
  if (isLoading || !plan) {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        {t('planner.shareDialog.loading')}
      </p>
    );
  }

  const stand = plan.workshop.lastModified ? formatStand(plan.workshop.lastModified, dateLocale, t) : null;
  const copySnapshotLink = async () => {
    const url = buildSnapshotUrl(plan, activeDayId ? getDayParamValue(plan, activeDayId) : null);
    try {
      if (!url) throw new Error('Plan could not be encoded');
      await navigator.clipboard.writeText(url);
      triggerCopied();
    } catch {
      resetCopied();
      toast.error(t('planner.copyLinkError'));
    }
  };

  return (
    <div className="space-y-6">
      <Section title={t('planner.urlLinkLabel')} aside={stand}>
        <p className="text-xs text-muted-foreground">{t('planner.shareDialog.snapshotDescription')}</p>
        <CopyButton
          copied={copied}
          label={t('planner.copySnapshotLink')}
          copiedLabel={t('planner.copySnapshotLinkCopied')}
          onClick={copySnapshotLink}
        />
      </Section>
      <Section title={t('planner.shareDialog.exportTitle')}>
        <div className="grid gap-2 sm:grid-cols-3">
          {canPrint && (
            <Button variant="outline" size="sm" className="gap-2" onClick={() => window.print()}>
              <Printer className="h-4 w-4" />
              {t('planner.shareDialog.print')}
            </Button>
          )}
          <Button variant="outline" size="sm" className="gap-2" onClick={onExportJson ?? (() => exportJson(plan))}>
            <Braces className="h-4 w-4" />
            {t('planner.exportJson')}
          </Button>
          <Button variant="outline" size="sm" className="gap-2" onClick={onExportCsv ?? (() => exportCsv(plan))}>
            <FileSpreadsheet className="h-4 w-4" />
            {t('planner.exportCsv')}
          </Button>
        </div>
      </Section>
    </div>
  );
};

export const ShareDialog = ({
  open,
  onOpenChange,
  sessionId,
  title,
  plan,
  activeDayId,
  onExportJson,
  onExportCsv,
}: ShareDialogProps) => {
  const { t } = useTranslation('common');
  const isMobile = useIsMobile();
  const loaded = useDialogPlan(open, sessionId, plan);
  const heading = t('planner.shareDialog.title', { title });
  const body = (
    <ShareDialogBody
      plan={loaded.plan}
      activeDayId={activeDayId}
      onExportJson={onExportJson}
      onExportCsv={onExportCsv}
      canPrint={plan !== undefined}
      isLoading={loaded.isLoading}
      hasError={loaded.hasError}
      onRetry={loaded.retry}
    />
  );

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent className="max-h-[92dvh] print:hidden">
          <DrawerHeader className="text-left">
            <DrawerTitle className="truncate">{heading}</DrawerTitle>
            <DrawerDescription>{t('planner.shareDialog.description')}</DrawerDescription>
          </DrawerHeader>
          <div className="overflow-y-auto px-4 pb-6">{body}</div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md print:hidden">
        <DialogHeader>
          <DialogTitle className="truncate pr-6">{heading}</DialogTitle>
          <DialogDescription>{t('planner.shareDialog.description')}</DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
};
