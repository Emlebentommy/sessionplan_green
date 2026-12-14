import { useTranslation } from 'react-i18next';
import { PlaceholderPage } from '@/components/states/PlaceholderPage';

/** `/` – session overview. Placeholder: replaced by package C (dashboard). */
export default function DashboardPage() {
  const { t } = useTranslation('app');
  return <PlaceholderPage title={t('nav.sessions')} />;
}
