import { useTranslation } from 'react-i18next';

/** Full-screen loading indicator (route chunks, auth start-up). */
export function LoadingScreen({ label }: { label?: string }) {
  const { t } = useTranslation('app');
  return (
    <div className="flex min-h-screen items-center justify-center" role="status" aria-live="polite">
      <div className="text-center">
        <div className="mb-4 inline-block h-8 w-8 animate-spin rounded-full border-b-2 border-foreground" aria-hidden="true" />
        <p className="text-muted-foreground">{label ?? t('loading')}</p>
      </div>
    </div>
  );
}
