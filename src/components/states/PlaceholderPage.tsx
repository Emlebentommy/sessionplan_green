import { useTranslation } from 'react-i18next';
import { usePageTitle } from '@/hooks/usePageTitle';

/**
 * Temporary stand-in for a page that is still being built (see the page
 * files under src/pages). Remove it together with the last placeholder.
 */
export function PlaceholderPage({ title }: { title?: string }) {
  const { t } = useTranslation('app');
  usePageTitle(title);
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-10 sm:px-6">
      {title && <h1 className="text-2xl font-bold tracking-tight">{title}</h1>}
      <p className="mt-2 text-muted-foreground">{t('placeholder.notYetAvailable')}</p>
    </div>
  );
}
