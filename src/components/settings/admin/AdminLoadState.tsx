import { useTranslation } from 'react-i18next';
import { Loader2, RotateCw } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { FormMessage } from '@/components/auth/AuthFormFields';
import type { LoadStatus } from './useAdminData';

/** Loading indicator or load error with retry for an admin tab; renders nothing once loaded. */
export function AdminLoadState({ status, onRetry }: { status: LoadStatus; onRetry(): void }) {
  const { t } = useTranslation('account');
  if (status === 'loading') {
    return (
      <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {t('common.loading')}
      </p>
    );
  }
  if (status === 'error') {
    return (
      <FormMessage>
        <div className="flex flex-wrap items-center gap-3">
          <span>{t('common.loadFailed')}</span>
          <Button size="sm" variant="outline" onClick={onRetry}>
            <RotateCw aria-hidden="true" />
            {t('common.retry')}
          </Button>
        </div>
      </FormMessage>
    );
  }
  return null;
}
