import { useTranslation } from 'react-i18next';
import { PlaceholderPage } from '@/components/states/PlaceholderPage';

/** `/settings/:tab?` – personal and admin settings. Placeholder: replaced by package D. */
export default function SettingsPage() {
  const { t } = useTranslation('app');
  return <PlaceholderPage title={t('nav.settings')} />;
}
