/**
 * useCreateSessionFromPlan — Saves a plan as a new session of the logged-in
 * person and opens it.
 *
 * Imports (file, drop, AI text), templates, "Als Kopie speichern" and taking
 * over a snapshot all go through here, so they never overwrite the open
 * session. File values of own fields only survive with `attachmentsFrom`
 * ("Als Kopie speichern": the server copies the files); every other path
 * drops them, since the new session would not have the files.
 */
import { useCallback, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { createSession, type CreateSessionInput } from '@/lib/api/sessions';
import { isApiError } from '@/lib/api/client';
import { stripAttachmentValues } from '@/lib/plan-fields';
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
  /** Copy the files the plan refers to from this session or public link (else file values are dropped). */
  attachmentsFrom?: CreateSessionInput['attachmentsFrom'];
  /** For the activity log: `import` (a file), `copy` („Als Kopie speichern“, a snapshot), else `new`. */
  origin?: CreateSessionInput['origin'];
}

export interface CreateSessionFromPlan {
  /** Creates the session and navigates to it; resolves with its id, or null after an error toast. */
  createSessionFromPlan: (data: WorkshopData, options?: CreateSessionFromPlanOptions) => Promise<string | null>;
  isCreating: boolean;
}

export function useCreateSessionFromPlan(): CreateSessionFromPlan {
  const { t } = useTranslation('common');
  const { t: tFields } = useTranslation('fields');
  const navigate = useNavigate();
  const [isCreating, setIsCreating] = useState(false);
  // A second click while the first request runs must not create a second session.
  const creatingRef = useRef(false);

  const createSessionFromPlan = useCallback(
    async function create(data: WorkshopData, options: CreateSessionFromPlanOptions = {}): Promise<string | null> {
      const { title, successMessage, onCreated, replace = false, attachmentsFrom, origin } = options;
      if (creatingRef.current) return null;
      creatingRef.current = true;
      setIsCreating(true);
      const titled = title === undefined ? data : { ...data, workshop: { ...data.workshop, title } };
      const plan = attachmentsFrom ? titled : stripAttachmentValues(titled);
      try {
        const session = await createSession({
          data: plan,
          stats: planStats(plan),
          ...(attachmentsFrom && { attachmentsFrom }),
          ...(origin && { origin }),
        });
        onCreated?.(session.id);
        if (successMessage) toast.success(successMessage);
        navigate(sessionPath(session.id), { replace });
        return session.id;
      } catch (error) {
        if (attachmentsFrom && isApiError(error) && error.status === 422 && error.fields?.attachmentsFrom) {
          // The files could not be copied (no access any more, storage full): offer the copy without them.
          toast.error(tFields('copy.attachmentsFailed'), {
            description: error.fields.attachmentsFrom,
            action: {
              label: tFields('copy.withoutAttachments'),
              onClick: () => void create(data, { ...options, attachmentsFrom: undefined }),
            },
          });
          return null;
        }
        const tooLarge = isApiError(error) && error.status === 413;
        toast.error(t(tooLarge ? 'planner.createSession.tooLarge' : 'planner.createSession.failed'));
        return null;
      } finally {
        creatingRef.current = false;
        setIsCreating(false);
      }
    },
    [navigate, t, tFields],
  );

  return { createSessionFromPlan, isCreating };
}
