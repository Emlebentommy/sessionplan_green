/**
 * usePlanExports — Downloads a plan as JSON (re-importable) or CSV, with a
 * confirmation toast. Shared by the planner's menus and the share dialog.
 */
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import type { CsvColumnLabels } from '@/lib/workshop-csv';
import { handleChunkLoadError } from '@/lib/lazyRoute';
import { exportWorkshopAsJson } from '@/lib/workshopLocalStorage';
import { withDisplayNames } from '@/lib/workshopUtils';
import type { WorkshopData } from '@/types/workshop';

export interface PlanExports {
  exportJson: (plan: WorkshopData) => void;
  exportCsv: (plan: WorkshopData) => void;
}

export function usePlanExports(): PlanExports {
  const { t, i18n } = useTranslation('common');

  const exportJson = useCallback((plan: WorkshopData) => {
    exportWorkshopAsJson(plan);
    toast.success(t('planner.exportSuccess'));
  }, [t]);

  const exportCsv = useCallback((plan: WorkshopData) => {
    const labels: CsvColumnLabels = {
      nr: t('settings.csv.nr'),
      from: t('settings.csv.from'),
      to: t('settings.csv.to'),
      duration: t('settings.csv.duration'),
      type: t('settings.csv.type'),
      title: t('settings.csv.title'),
      breakoutGroup: t('settings.csv.breakoutGroup'),
      people: t('settings.csv.people'),
      teams: t('settings.csv.teams'),
      material: t('settings.csv.material'),
      notes: t('settings.csv.notes'),
      total: t('settings.csv.total'),
      dayTotal: t('settings.csv.dayTotal'),
      day: (index) => t('days.label', { index }),
      group: t('settings.csv.group'),
      breakout: t('settings.csv.breakout'),
      block: t('settings.csv.block'),
      all: t('settings.csv.all'),
    };
    const displayed = withDisplayNames(plan, t);
    const locale = i18n.language === 'de' ? 'de' : 'en';
    // The CSV builder is only needed for this rare action.
    void import('@/lib/workshop-csv').then(
      ({ buildWorkshopCsv, downloadWorkshopCsv }) => {
        downloadWorkshopCsv(displayed.workshop.title, buildWorkshopCsv(displayed, labels, locale));
        toast.success(t('planner.exportSuccess'));
      },
      (error: unknown) => {
        if (!handleChunkLoadError(error)) throw error;
      },
    );
  }, [t, i18n.language]);

  return { exportJson, exportCsv };
}
