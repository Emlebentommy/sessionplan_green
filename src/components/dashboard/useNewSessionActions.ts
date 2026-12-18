/**
 * useNewSessionActions — the ways to start a session from the overview:
 * empty, from a template and from a JSON file (picked or dropped). Each
 * creates a new own session and opens it. (AI assistants create sessions
 * themselves through the MCP connection, see src/components/ai.)
 *
 * An empty session (with the default text fields „Notizen“ and „Regie“,
 * `createNewSessionPlan`) opens with `START_PLAN_STATE`, so the planner adds and
 * focuses the first block right away. Templates and imports keep their fields. Everything else goes through
 * `useCreateSessionFromPlan` like the imports in the planner.
 */
import { useCallback, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { useCreateSessionFromPlan } from '@/hooks/useCreateSessionFromPlan';
import { createSession } from '@/lib/api/sessions';
import { sessionPath } from '@/lib/routes';
import { START_PLAN_STATE } from '@/lib/start-plan';
import { planStats } from '@/lib/workshopServer';
import { importWorkshopFromJson, type WorkshopTemplate } from '@/lib/workshopStorage';
import { DEFAULT_TEXT_FIELD_NAME, createNewSessionPlan, type WorkshopData } from '@/types/workshop';
import { toastSessionError } from './dashboardErrors';

export interface NewSessionActions {
  /** Creates an empty session and opens it with the first block added. */
  createEmpty(): Promise<void>;
  /** Creates a session from a library template and opens it. */
  createFromTemplate(template: WorkshopTemplate): Promise<void>;
  /** Imports a JSON file as a new session; an unreadable file only shows a toast. */
  importFile(file: File): Promise<void>;
  /** True while a session is being created. */
  isCreating: boolean;
}

export function useNewSessionActions(): NewSessionActions {
  const { t } = useTranslation('dashboard');
  const { t: tFields } = useTranslation('fields');
  const navigate = useNavigate();
  const { createSessionFromPlan, isCreating: isCreatingFromPlan } = useCreateSessionFromPlan();
  const [isCreatingEmpty, setIsCreatingEmpty] = useState(false);
  // A double click must not create two sessions.
  const creatingRef = useRef(false);

  const createEmpty = useCallback(async () => {
    if (creatingRef.current) return;
    creatingRef.current = true;
    setIsCreatingEmpty(true);
    try {
      // A new session starts with „Notizen“ and the own text field „Regie“, side by side.
      const data = createNewSessionPlan(tFields('defaults.textFieldName', { defaultValue: DEFAULT_TEXT_FIELD_NAME }));
      const session = await createSession({ data, stats: planStats(data) });
      navigate(sessionPath(session.id), { state: START_PLAN_STATE });
    } catch (error) {
      toastSessionError(error, 'create', t);
    } finally {
      creatingRef.current = false;
      setIsCreatingEmpty(false);
    }
  }, [navigate, t, tFields]);

  const createFromTemplate = useCallback(async (template: WorkshopTemplate) => {
    await createSessionFromPlan(template.data);
  }, [createSessionFromPlan]);

  const importFile = useCallback(async (file: File) => {
    let data: WorkshopData;
    try {
      data = await importWorkshopFromJson(file);
    } catch {
      toast.error(t('import.invalidFile', { name: file.name }));
      return;
    }
    await createSessionFromPlan(data, { successMessage: t('import.imported'), origin: 'import' });
  }, [createSessionFromPlan, t]);

  return {
    createEmpty,
    createFromTemplate,
    importFile,
    isCreating: isCreatingEmpty || isCreatingFromPlan,
  };
}
