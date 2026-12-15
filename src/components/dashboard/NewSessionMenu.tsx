/**
 * "Neue Session" split button: the main part creates an empty session, the
 * menu offers a template, a JSON file and the AI-assisted import.
 */
import { useTranslation } from 'react-i18next';
import { ChevronDown, FilePlus2, FileUp, LayoutTemplate, Loader2, Plus, Sparkles } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/primitives/dropdown-menu';

export interface NewSessionMenuProps {
  onCreate(): void;
  onFromTemplate(): void;
  onImportFile(): void;
  onAiImport(): void;
  isCreating: boolean;
}

export function NewSessionMenu({ onCreate, onFromTemplate, onImportFile, onAiImport, isCreating }: NewSessionMenuProps) {
  const { t } = useTranslation('dashboard');
  return (
    <div className="flex">
      <Button onClick={onCreate} disabled={isCreating} aria-busy={isCreating || undefined} className="rounded-r-none">
        {isCreating ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Plus aria-hidden="true" />}
        {t('new.button')}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            size="icon"
            disabled={isCreating}
            className="rounded-l-none border-l border-primary-foreground/25"
            aria-label={t('new.more')}
          >
            <ChevronDown aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem className="gap-2" onSelect={onCreate}>
            <FilePlus2 className="h-4 w-4" aria-hidden="true" />
            {t('new.empty')}
          </DropdownMenuItem>
          <DropdownMenuItem className="gap-2" onSelect={onFromTemplate}>
            <LayoutTemplate className="h-4 w-4" aria-hidden="true" />
            {t('new.fromTemplate')}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="gap-2" onSelect={onImportFile}>
            <FileUp className="h-4 w-4" aria-hidden="true" />
            {t('new.importFile')}
          </DropdownMenuItem>
          <DropdownMenuItem className="gap-2" onSelect={onAiImport}>
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            {t('new.aiImport')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
