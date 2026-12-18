/**
 * usePlannerDataActions — Exchanging the open plan with files and the
 * personal library: exports, saving a block or the session as a template.
 * Importing a file or starting from a template creates another session: that
 * lives on the overview, not in the planner.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useLibrary } from '@/contexts/LibraryContext';
import type { WorkshopData, WorkshopItem } from '@/types/workshop';
import { usePlanExports } from './usePlanExports';

interface UsePlannerDataActionsArgs {
  plan: WorkshopData;
}

interface PlannerDataActions {
  handleExport: () => void;
  handleExportCsv: () => void;
  /** „Als Block-Vorlage speichern“ (card menu). */
  handleSaveToLibrary: (item: WorkshopItem) => Promise<void>;
  saveTemplateDialogOpen: boolean;
  setSaveTemplateDialogOpen: (open: boolean) => void;
  templateName: string;
  setTemplateName: (name: string) => void;
  handleSaveAsTemplate: () => Promise<void>;
}

export const usePlannerDataActions = ({ plan }: UsePlannerDataActionsArgs): PlannerDataActions => {
  const { t } = useTranslation('common');
  const { saveBlock, saveTemplate } = useLibrary();
  const { exportJson, exportCsv } = usePlanExports();
  const [saveTemplateDialogOpen, setSaveTemplateDialogOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');

  return {
    handleExport: () => exportJson(plan),
    handleExportCsv: () => exportCsv(plan),
    handleSaveToLibrary: async (item) => {
      try {
        await saveBlock(item.title, item);
        toast.success(t('dialog.savedToLibrary'));
      } catch {
        toast.error(t('dialog.librarySaveFailed'));
      }
    },
    saveTemplateDialogOpen,
    setSaveTemplateDialogOpen,
    templateName,
    setTemplateName,
    handleSaveAsTemplate: async () => {
      const name = templateName.trim();
      if (!name) return;
      try {
        await saveTemplate(name, plan);
      } catch {
        toast.error(t('dialog.templateSaveFailed'));
        return;
      }
      toast.success(t('dialog.templateSaved'));
      setTemplateName('');
      setSaveTemplateDialogOpen(false);
    },
  };
};
