/**
 * useCreateSessionFromPlan — Saves a plan as a new session of the logged-in
 * person and opens it.
 *
 * Imports (file, drop, AI text), templates, "Als Kopie speichern" and taking
 * over a snapshot all go through here, so they never overwrite the open
 * session.
 */
import { useCallback, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { createSession } from '@/lib/api/sessions';
import { isApiError } from '@/lib/api/client';
import { sessionPath } from '@/lib/routes';
import { planStats } from '@/lib/workshopServer';
import type { WorkshopData } from '@/types/workshop';

export interface CreateSessionFromPlanOptions {
  /** Title of the new session instead of the plan's own. */
  title?: string;
  /** Toast once the session exists. */
  successMessage?: string;
  /** Runs once the session exists, right before it opens. */
  onCreated?: (sessionId: string) => void;
  /** Replace the current history entry instead of adding one (the page left has no way back). */
  replace?: boolean;
}

export interface CreateSessionFromPlan {
  /** Creates the session and navigates to it; resolves with its id, or null after an error toast. */
  createSessionFromPlan: (data: WorkshopData, options?: CreateSessionFromPlanOptions) => Promise<string | null>;
  isCreating: boolean;
}

export function useCreateSessionFromPlan(): CreateSessionFromPlan {
  const { t } = useTranslation('common');
  const navigate = useNavigate();
  const [isCreating, setIsCreating] = useState(false);
  // A second click while the first request runs must not create a second session.
  const creatingRef = useRef(false);

  const createSessionFromPlan = useCallback(
    async (data: WorkshopData, { title, successMessage, onCreated, replace = false }: CreateSessionFromPlanOptions = {}) => {
      if (creatingRef.current) return null;
      creatingRef.current = true;
      setIsCreating(true);
      const plan = title === undefined ? data : { ...data, workshop: { ...data.workshop, title } };
      try {
        const session = await createSession({ data: plan, stats: planStats(plan) });
        onCreated?.(session.id);
        if (successMessage) toast.success(successMessage);
        navigate(sessionPath(session.id), { replace });
        return session.id;
      } catch (error) {
        const tooLarge = isApiError(error) && error.status === 413;
        toast.error(t(tooLarge ? 'planner.createSession.tooLarge' : 'planner.createSession.failed'));
        return null;
      } finally {
        creatingRef.current = false;
        setIsCreating(false);
      }
    },
    [navigate, t],
  );

  return { createSessionFromPlan, isCreating };
}
