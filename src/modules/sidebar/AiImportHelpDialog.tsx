import { useCallback, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/primitives/dialog';
import { useIsMobile } from '@/hooks/use-mobile';
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/primitives/drawer';
import { AiImportPathManual } from '@/modules/sidebar/AiImportPathManual';

interface AiImportHelpDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Imports pasted JSON as a new session; rejects when the JSON is invalid. */
  onImportText?: (text: string) => Promise<void>;
  /** Imports a JSON file as a new session; rejects when it is invalid. */
  onImportFile?: (file: File) => Promise<void>;
}

/**
 * AI-assisted import: copy a prompt into any chat, paste the answer, import
 * it as a new session. Dialog on desktop, drawer on phones.
 */
export const AiImportHelpDialog = ({ open, onOpenChange, onImportText, onImportFile }: AiImportHelpDialogProps) => {
  const { t } = useTranslation('common');
  const { t: tAccount } = useTranslation('account');
  const isMobile = useIsMobile();

  const [response, setResponse] = useState('');
  const [copied, setCopied] = useState(false);
  const [importError, setImportError] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleImported = useCallback(() => {
    setResponse('');
    setImportError(false);
    setIsImporting(false);
    onOpenChange(false);
  }, [onOpenChange]);

  const runImport = useCallback(
    async (action: () => Promise<void>) => {
      setIsImporting(true);
      setImportError(false);
      try {
        await action();
        handleImported();
      } catch {
        // Keep the dialog open so the person can fix the JSON or pick another file.
        setImportError(true);
        setIsImporting(false);
      }
    },
    [handleImported],
  );

  const content = (
    <AiImportPathManual
      response={response}
      onResponseChange={(value) => {
        setResponse(value);
        setImportError(false);
      }}
      copied={copied}
      onCopiedChange={setCopied}
      importError={importError}
      isImporting={isImporting}
      onImportText={onImportText ? (text) => runImport(() => onImportText(text)) : undefined}
      onImportFile={onImportFile ? (file) => runImport(() => onImportFile(file)) : undefined}
      onPickFile={() => fileInputRef.current?.click()}
      fileInputRef={fileInputRef}
    />
  );

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent className="max-h-[92dvh]">
          <DrawerHeader className="text-left">
            <DrawerTitle className="flex items-center gap-2">
              <Sparkles className="h-5 w-5 text-primary-text" aria-hidden="true" />
              {t('settings.aiTitle')}
            </DrawerTitle>
            <DrawerDescription>{tAccount('aiImport.description')}</DrawerDescription>
          </DrawerHeader>
          <div className="overflow-y-auto px-4 pb-6">{content}</div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-xl max-h-[85vh] flex flex-col overflow-hidden p-0">
        <DialogHeader className="px-6 pt-6 pb-2">
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-5 w-5 text-primary-text" aria-hidden="true" />
            {t('settings.aiTitle')}
          </DialogTitle>
          <DialogDescription>{tAccount('aiImport.description')}</DialogDescription>
        </DialogHeader>
        <div className="flex-1 overflow-y-auto px-6 pb-6">{content}</div>
      </DialogContent>
    </Dialog>
  );
};
