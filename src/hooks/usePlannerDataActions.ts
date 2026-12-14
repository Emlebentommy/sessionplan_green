/**
 * usePlannerDataActions — Exchanging plan data with files and the personal
 * library: exports, imports, block library and templates.
 *
 * Imports and templates always become a new session (useCreateSessionFromPlan),
 * so they never overwrite the open one.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useLibrary } from '@/contexts/LibraryContext';
import { importWorkshopFromJson, parseWorkshopJson, type WorkshopTemplate } from '@/lib/workshopStorage';
import type { WorkshopData, WorkshopItem } from '@/types/workshop';
import { usePlanExports } from './usePlanExports';
import { useCreateSessionFromPlan } from './useCreateSessionFromPlan';

interface UsePlannerDataActionsArgs {
  plan: WorkshopData;
}

interface PlannerDataActions {
  handleExport: () => void;
  handleExportCsv: () => void;
  /** Imports a JSON file as a new session. */
  handleImport: (file: File) => Promise<void>;
  /** Imports pasted JSON (AI import) as a new session; rejects when the text is no valid plan. */
  handleImportText: (text: string) => Promise<void>;
  handleSaveToLibrary: (item: WorkshopItem) => Promise<void>;
  /** Starts a new session from a template. */
  handleLoadTemplate: (template: WorkshopTemplate) => void;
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
  const { createSessionFromPlan } = useCreateSessionFromPlan();
  const [saveTemplateDialogOpen, setSaveTemplateDialogOpen] = useState(false);
  const [templateName, setTemplateName] = useState('');

  const importAsSession = async (data: WorkshopData) => {
    await createSessionFromPlan(data, { successMessage: t('planner.importSuccess') });
  };

  return {
    handleExport: () => exportJson(plan),
    handleExportCsv: () => exportCsv(plan),
    handleImport: async (file) => {
      let data: WorkshopData;
      try {
        data = await importWorkshopFromJson(file);
      } catch {
        toast.error(t('planner.importFailed'));
        return;
      }
      await importAsSession(data);
    },
    handleImportText: async (text) => {
      await importAsSession(parseWorkshopJson(text));
    },
    handleSaveToLibrary: async (item) => {
      try {
        await saveBlock(item.title, item);
        toast.success(t('dialog.savedToLibrary'));
      } catch {
        toast.error(t('dialog.librarySaveFailed'));
      }
    },
    handleLoadTemplate: (template) => {
      void createSessionFromPlan(template.data, { successMessage: t('dialog.templateLoaded') });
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
        toast.error(t('dialog.librarySaveFailed'));
        return;
      }
      toast.success(t('dialog.templateSaved'));
      setTemplateName('');
      setSaveTemplateDialogOpen(false);
    },
  };
};
