import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from './atoms/ConfirmDialog';
import type { WorkshopTemplate } from '@/lib/libraryApi';

interface SidebarDialogsProps {
  pendingTemplate: WorkshopTemplate | null;
  onClearPendingTemplate: () => void;
  onConfirmLoadTemplate: () => void;
}

export const SidebarDialogs = ({
  pendingTemplate,
  onClearPendingTemplate,
  onConfirmLoadTemplate,
}: SidebarDialogsProps) => {
  const { t } = useTranslation('common');

  return (
    <>
      <ConfirmDialog
        open={!!pendingTemplate}
        onOpenChange={(open) => !open && onClearPendingTemplate()}
        title={t('dialog.loadTemplateConfirm')}
        description={t('dialog.loadTemplateDescription')}
        confirmLabel={t('dialog.loadTemplate')}
        cancelLabel={t('dialog.cancel')}
        onConfirm={onConfirmLoadTemplate}
      />
    </>
  );
};
