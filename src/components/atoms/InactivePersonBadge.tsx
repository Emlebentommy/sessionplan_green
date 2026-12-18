import type { HTMLAttributes } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';

/**
 * „Inaktiv“ next to the name of a person whose account has no access to the
 * session any more (`personDisplay().inactive`); the tooltip and screen
 * readers get „Inaktiv – kein Zugriff mehr“. Used in the person lists
 * (sidebar „Mitwirkende“, the assign pickers, the presenter).
 */
export const InactivePersonBadge = ({ className, ...rest }: HTMLAttributes<HTMLSpanElement>) => {
  const { t } = useTranslation('common');
  return (
    <span {...rest} className={cn('person-inactive-badge', className)} title={t('people.inactive')} data-person-inactive="">
      <span aria-hidden="true">{t('people.inactiveShort')}</span>
      <span className="sr-only">{t('people.inactive')}</span>
    </span>
  );
};
