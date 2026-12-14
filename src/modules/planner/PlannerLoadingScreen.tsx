import { useTranslation } from 'react-i18next';

/** Shown while the planner loads its session or public link from the server. */
export const PlannerLoadingScreen = () => {
  const { t } = useTranslation('common');

  return (
    <div className="flex min-h-screen w-full items-center justify-center bg-background">
      <div role="status" className="flex flex-col items-center gap-3 text-muted-foreground">
        <svg className="h-6 w-6 animate-spin" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" aria-hidden>
          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8v8H4z" />
        </svg>
        <span className="text-sm">{t('planner.loadingSession')}</span>
      </div>
    </div>
  );
};
