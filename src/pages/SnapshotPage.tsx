import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { DynamicLinkErrorPage } from '@/components/sections/DynamicLinkErrorPage';
import { PlannerLoadingScreen } from '@/modules/planner/PlannerLoadingScreen';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { useCreateSessionFromPlan } from '@/hooks/useCreateSessionFromPlan';
import { clearPendingSnapshotImport, readPendingSnapshotImport, type PendingSnapshotImport } from '@/lib/pendingSnapshotImport';
import { ROUTES } from '@/lib/routes';
import { parseWorkshopJson } from '@/lib/workshopLocalStorage';
import { getWorkshopFromHash } from '@/lib/workshopUrl';

const DATA_PREFIX = '#data=';

/** The address that shows a waiting import again: the snapshot link it came from. */
const snapshotLocation = ({ encoded, day }: PendingSnapshotImport) => ({
  pathname: ROUTES.snapshot,
  search: day ? `?day=${encodeURIComponent(day)}` : '',
  hash: `data=${encoded}`,
});

/**
 * `/snapshot#data=…` – a plan carried in the link itself (no server, no
 * login), shown read-only. Taking it over creates a new own session; logged
 * out, that goes through the login page and finishes here afterwards.
 */
export default function SnapshotPage() {
  const { t } = useTranslation('common');
  const location = useLocation();
  const navigate = useNavigate();
  const auth = useOptionalAuth();
  const { createSessionFromPlan } = useCreateSessionFromPlan();

  const hasData = location.hash.startsWith(DATA_PREFIX) && location.hash.length > DATA_PREFIX.length;
  // A take-over started while logged out, back from the login page (the hash did not survive the trip).
  const [pending] = useState(() => (hasData ? null : readPendingSnapshotImport()));
  const [isTakingOver, setIsTakingOver] = useState(pending !== null);
  const data = useMemo(() => (hasData ? getWorkshopFromHash(location.hash) : null), [hasData, location.hash]);
  // Runs once, also when effects run twice (development).
  const handledRef = useRef(false);

  useEffect(() => {
    if (!pending || handledRef.current || auth?.status === 'loading') return;
    handledRef.current = true;
    clearPendingSnapshotImport();
    const showSnapshot = () => {
      setIsTakingOver(false);
      navigate(snapshotLocation(pending), { replace: true });
    };
    const decoded = getWorkshopFromHash(`${DATA_PREFIX}${pending.encoded}`);
    if (!auth?.user || !decoded) {
      showSnapshot();
      return;
    }
    let checked;
    try {
      checked = parseWorkshopJson(JSON.stringify(decoded));
    } catch {
      toast.error(t('planner.importFailed'));
      showSnapshot();
      return;
    }
    void createSessionFromPlan(checked, { successMessage: t('planner.snapshotTakenOver'), replace: true, origin: 'copy' }).then((id) => {
      if (!id) showSnapshot();
    });
  }, [pending, auth?.status, auth?.user, navigate, createSessionFromPlan, t]);

  if (isTakingOver) return <PlannerLoadingScreen />;
  if (!data) return <DynamicLinkErrorPage kind="unreadable" />;
  return <WorkshopPlanner key={location.hash} source={{ kind: 'snapshot', data }} />;
}
