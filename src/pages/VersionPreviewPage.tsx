/**
 * `/s/:sessionId/versions/:versionId` – preview of a saved version: a
 * read-only planner of the version as this person may read it (fields hidden
 * from them are left out), with the banner „Vorschau.“, „Diese Version
 * wiederherstellen“ (as the server allows) and „Zur aktuellen Fassung“ (also
 * Esc and the close button). Editors and the owner only: the API answers
 * viewers 403 and everyone else 404. Print and the exports work as in any
 * read-only plan; „Als neue Session speichern“ makes a copy of it.
 *
 * A restore from here goes straight to the server (there is nothing to save
 * first) and then opens the session, which announces it with „Rückgängig“.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { LayoutList, Link2Off, RotateCw, ShieldOff, type LucideIcon } from 'lucide-react';
import { WorkshopPlanner } from '@/components/states/WorkshopPlanner';
import { ErrorPage } from '@/components/states/ErrorPage';
import { DynamicLinkErrorPage } from '@/components/sections/DynamicLinkErrorPage';
import { PlannerLoadingScreen } from '@/modules/planner/PlannerLoadingScreen';
import { VersionPreviewBanner } from '@/modules/planner/SessionBanners';
import { RestoreVersionDialog } from '@/modules/history/RestoreVersionDialog';
import { safeT, versionSentenceLabel, type HistoryT } from '@/modules/history/historyFormat';
import type { HistoryRouterState } from '@/modules/history/historyRouterState';
import { useLocale } from '@/contexts/LocaleContext';
import { useOnline } from '@/hooks/useOnline';
import { usePageTitle } from '@/hooks/usePageTitle';
import type { RestoreOutcome } from '@/hooks/useWorkshop';
import { isApiError } from '@/lib/api/client';
import { getVersionDetail, restoreSessionVersion } from '@/lib/api/history';
import { createCommitId, getSession } from '@/lib/api/sessions';
import type { RestoreResult, VersionDetail } from '@/lib/api/types';
import { ROUTES, sessionPath } from '@/lib/routes';
import { withoutNegativeDurations } from '@/lib/workshopUtils';

type LoadState =
  | { status: 'loading' }
  | { status: 'ready'; detail: VersionDetail }
  | { status: 'notFound' }
  | { status: 'forbidden' }
  | { status: 'failed'; kind: 'offline' | 'network' | 'timeout' | 'server' };

const parseVersionId = (raw: string): number | null => (/^[1-9]\d{0,9}$/.test(raw) ? Number(raw) : null);

/**
 * Restores from the preview. A lost answer is settled like in the planner: the
 * session's commitId tells whether it went through.
 */
const restoreFromPreview = async (sessionId: string, versionId: number): Promise<{ outcome: RestoreOutcome; result: RestoreResult | null }> => {
  const commitId = createCommitId();
  try {
    const result = await restoreSessionVersion(sessionId, versionId, commitId);
    return { outcome: { status: 'restored', result }, result };
  } catch (error) {
    if (isApiError(error) && error.isNetworkError) {
      try {
        const session = await getSession(sessionId);
        return session.commitId === commitId
          ? { outcome: { status: 'restored', result: null }, result: null }
          : { outcome: { status: 'notRestored' }, result: null };
      } catch {
        return { outcome: { status: 'notRestored' }, result: null };
      }
    }
    return { outcome: { status: 'failed', error }, result: null };
  }
};

const ErrorView = ({ icon, title, text, sessionId }: { icon: LucideIcon; title: string; text: string; sessionId: string }) => {
  const { t } = useTranslation('history');
  usePageTitle(title);
  return (
    <ErrorPage
      icon={icon}
      title={title}
      description={text}
      primaryAction={{ label: t('preview.toSession'), to: sessionPath(sessionId), icon: RotateCw }}
      secondaryActions={[{ label: t('preview.toOverview'), to: ROUTES.dashboard, icon: LayoutList }]}
    />
  );
};

export default function VersionPreviewPage() {
  const { sessionId = '', versionId: rawVersionId = '' } = useParams();
  const versionId = parseVersionId(rawVersionId);
  const navigate = useNavigate();
  const { t: translate } = useTranslation('history');
  // The version's name is inserted as plain text, never read by i18next.
  const t = useMemo(() => safeT(translate as unknown as HistoryT), [translate]);
  const { dateLocale } = useLocale();
  const online = useOnline();
  const [state, setState] = useState<LoadState>(() => (versionId === null ? { status: 'notFound' } : { status: 'loading' }));
  const [attempt, setAttempt] = useState(0);
  const [restoreOpen, setRestoreOpen] = useState(false);

  useEffect(() => {
    if (versionId === null) {
      setState({ status: 'notFound' });
      return;
    }
    const controller = new AbortController();
    setState({ status: 'loading' });
    getVersionDetail(sessionId, versionId, { signal: controller.signal })
      .then((detail) => setState({ status: 'ready', detail: { ...detail, data: withoutNegativeDurations(detail.data) } }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (isApiError(error) && error.status === 404) setState({ status: 'notFound' });
        else if (isApiError(error) && error.status === 403) setState({ status: 'forbidden' });
        else {
          const code = isApiError(error) ? error.code : 'network';
          setState({ status: 'failed', kind: code === 'offline' || code === 'timeout' || code === 'network' ? code : 'server' });
        }
      });
    return () => controller.abort();
  }, [sessionId, versionId, attempt]);

  const backToCurrent = useCallback(() => {
    const routerState: HistoryRouterState = { history: { tab: 'versions', versionId } };
    navigate(sessionPath(sessionId), { state: routerState });
  }, [navigate, sessionId, versionId]);

  if (state.status === 'loading') return <PlannerLoadingScreen />;
  if (state.status === 'notFound') {
    return <ErrorView icon={Link2Off} title={t('preview.notFoundTitle')} text={t('preview.notFoundText')} sessionId={sessionId} />;
  }
  if (state.status === 'forbidden') {
    return <ErrorView icon={ShieldOff} title={t('preview.forbiddenTitle')} text={t('errors.forbidden')} sessionId={sessionId} />;
  }
  if (state.status === 'failed') return <DynamicLinkErrorPage kind={state.kind} onRetry={() => setAttempt((value) => value + 1)} />;

  const { detail } = state;
  const { version } = detail;
  // „Du siehst die automatische Version vom …“ / „… die Version „X“ vom …“ (date of capture, as in the list).
  const label = versionSentenceLabel(version, dateLocale, t, { withDate: true });

  const onRestored = (result: RestoreResult | null) => {
    const routerState: HistoryRouterState = {
      history: { tab: 'versions' },
      restored: {
        version: { id: version.id, name: version.name, kind: version.kind, createdAt: version.createdAt },
        beforeRestoreId: result && !result.unchanged ? result.beforeRestore.id : null,
      },
    };
    navigate(sessionPath(sessionId), { replace: true, state: routerState });
  };

  const banner = (
    <>
      <VersionPreviewBanner
        title={t('preview.bannerTitle')}
        hint={t('preview.bannerHint', { label })}
        hiddenFieldsHint={detail.hiddenFieldCount > 0 ? t('preview.hiddenFields') : null}
        restoreLabel={t('preview.restore')}
        onRestore={version.can.restore && version.isCurrent !== true ? () => setRestoreOpen(true) : undefined}
        backLabel={t('preview.back')}
        onBack={backToCurrent}
      />
      {restoreOpen && (
        <RestoreVersionDialog
          open
          onOpenChange={setRestoreOpen}
          sessionId={sessionId}
          version={version}
          ownerName={null}
          hiddenFieldCount={detail.hiddenFieldCount}
          liveRunning={false}
          writeState={online ? 'ready' : 'offline'}
          restore={async () => (await restoreFromPreview(sessionId, version.id)).outcome}
          onRestored={onRestored}
          onGone={() => setState({ status: 'notFound' })}
          onForbidden={() => setState({ status: 'forbidden' })}
        />
      )}
    </>
  );

  return (
    <WorkshopPlanner
      key={`${sessionId}:${version.id}`}
      source={{ kind: 'version', sessionId, version, data: detail.data, hiddenFieldCount: detail.hiddenFieldCount }}
      previewBanner={banner}
      onBackToCurrent={backToCurrent}
      backLabel={t('preview.back')}
    />
  );
}
