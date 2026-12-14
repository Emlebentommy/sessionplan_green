import { useRouteError, isRouteErrorResponse } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Compass, LayoutGrid, RotateCw, TriangleAlert } from 'lucide-react';
import { usePageTitle } from '@/hooks/usePageTitle';
import { ErrorPage } from '@/components/states/ErrorPage';
import { ROUTES } from '@/lib/routes';

/** Router error element: 404 responses get the not-found page, everything else a generic error. */
export function ErrorBoundary() {
  const error = useRouteError();

  if (isRouteErrorResponse(error) && error.status === 404) {
    return <NotFoundPage />;
  }

  return <GenericError error={error} />;
}

/** 404 page, shared by the catch-all route and route errors with status 404. */
export function NotFoundPage() {
  const { t } = useTranslation('app');
  usePageTitle(t('errors.notFound'));

  return (
    <ErrorPage
      icon={Compass}
      eyebrow="404"
      title={t('errors.notFound')}
      description={t('errors.notFoundDesc')}
      primaryAction={{
        label: t('errors.toOverview'),
        icon: LayoutGrid,
        to: ROUTES.dashboard,
      }}
    />
  );
}

function GenericError({ error }: { error: unknown }) {
  const { t } = useTranslation('app');
  usePageTitle(t('errors.somethingWrong'));
  const errorMessage = error instanceof Error ? error.message : t('errors.somethingWrongDesc');

  return (
    <ErrorPage
      icon={TriangleAlert}
      tone="warning"
      title={t('errors.somethingWrong')}
      description={t('errors.somethingWrongDesc')}
      primaryAction={{
        label: t('errors.reload'),
        icon: RotateCw,
        onClick: () => window.location.reload(),
      }}
      secondaryActions={[
        {
          label: t('errors.toOverview'),
          icon: LayoutGrid,
          to: ROUTES.dashboard,
        },
      ]}
    >
      {import.meta.env.DEV && error instanceof Error && error.stack && (
        <details className="mt-6 max-h-60 overflow-auto rounded bg-muted p-4 text-left text-xs">
          <summary className="mb-2 cursor-pointer font-semibold">
            {errorMessage} · {t('errors.stackTrace')}
          </summary>
          <pre className="whitespace-pre-wrap text-destructive-text">{error.stack}</pre>
        </details>
      )}
    </ErrorPage>
  );
}
