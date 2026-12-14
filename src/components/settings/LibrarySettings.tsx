import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, FileText, Library, Loader2, Pencil, RotateCcw, RotateCw, Trash2, Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/primitives/button';
import { RenameInput } from '@/components/atoms/RenameInput';
import { FormMessage } from '@/components/auth/AuthFormFields';
import { useLibrary } from '@/contexts/LibraryContext';
import { useLocale } from '@/contexts/LocaleContext';
import { showUndoToast } from '@/hooks/useUndoToast';
import {
  LIBRARY_EXPORT_FILE_NAME,
  normalizeLibrary,
  parseLibraryFile,
  serializeLibrary,
  type BlockTemplate,
  type LibraryKind,
  type WorkshopTemplate,
} from '@/lib/libraryApi';
import { clearLegacyLibrary, readLegacyLibrary } from '@/lib/workshopLocalStorage';
import { ConfirmDialog } from '@/modules/sidebar/atoms/ConfirmDialog';
import { SettingsCard, SettingsSection } from './SettingsParts';
import { downloadTextFile, formatDateTime, readFileAsText } from './settingsUtils';

/** Failed library requests are reported (and rolled back) by the LibraryProvider. */
const ignoreFailure = () => undefined;

type Entry = BlockTemplate | WorkshopTemplate;

interface LibraryListProps {
  kind: LibraryKind;
  title: string;
  entries: Entry[];
}

function LibraryList({ kind, title, entries }: LibraryListProps) {
  const { t } = useTranslation('account');
  const { dateLocale } = useLocale();
  const library = useLibrary();
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');
  const Icon = kind === 'blocks' ? Library : FileText;

  const commitRename = (entry: Entry) => {
    setRenamingId(null);
    const name = draftName.trim();
    if (!name || name === entry.name) return;
    const rename = kind === 'blocks' ? library.renameBlock : library.renameTemplate;
    rename(entry.id, name).catch(ignoreFailure);
  };

  const handleDelete = async (entry: Entry) => {
    if (kind === 'blocks') {
      const deleted = await library.deleteBlock(entry.id).catch(ignoreFailure);
      if (deleted) {
        showUndoToast(t('library.deleted', { name: entry.name }), t('library.undo'), () => {
          library.restoreBlock(deleted).catch(ignoreFailure);
        });
      }
    } else {
      const deleted = await library.deleteTemplate(entry.id).catch(ignoreFailure);
      if (deleted) {
        showUndoToast(t('library.deleted', { name: entry.name }), t('library.undo'), () => {
          library.restoreTemplate(deleted).catch(ignoreFailure);
        });
      }
    }
  };

  return (
    <SettingsCard title={title}>
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('library.empty')}</p>
      ) : (
        <ul className="divide-y">
          {entries.map((entry) => (
            <li key={entry.id} className="flex items-center gap-3 py-2">
              <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                {renamingId === entry.id ? (
                  <RenameInput
                    value={draftName}
                    label={t('library.renameLabel', { name: entry.name })}
                    onChange={setDraftName}
                    onCommit={() => commitRename(entry)}
                    onCancel={() => setRenamingId(null)}
                    maxLength={200}
                    className="h-8"
                  />
                ) : (
                  <>
                    <p className="truncate text-sm font-medium">{entry.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {t('library.createdAt', { date: formatDateTime(entry.createdAt, dateLocale) })}
                    </p>
                  </>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1">
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('library.rename', { name: entry.name })}
                  title={t('library.rename', { name: entry.name })}
                  onClick={() => {
                    setDraftName(entry.name);
                    setRenamingId(entry.id);
                  }}
                >
                  <Pencil aria-hidden="true" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('library.delete', { name: entry.name })}
                  title={t('library.delete', { name: entry.name })}
                  onClick={() => void handleDelete(entry)}
                  className="text-destructive-text"
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </SettingsCard>
  );
}

/** Offer to take over the library an earlier version kept on this device. */
function LegacyLibraryNotice() {
  const { t } = useTranslation('account');
  const { blocks, templates, importEntries } = useLibrary();
  const [legacy, setLegacy] = useState(() => normalizeLibrary(readLegacyLibrary()));
  const [busy, setBusy] = useState(false);

  const missing = useMemo(() => {
    if (!legacy) return null;
    const known = new Set([...blocks, ...templates].map((entry) => entry.id));
    const newBlocks = legacy.blocks.filter((entry) => !known.has(entry.id));
    const newTemplates = legacy.templates.filter((entry) => !known.has(entry.id));
    return newBlocks.length + newTemplates.length > 0 ? { blocks: newBlocks, templates: newTemplates } : null;
  }, [legacy, blocks, templates]);

  if (!missing) return null;

  const dismiss = () => {
    clearLegacyLibrary();
    setLegacy(null);
  };

  const handleImport = async () => {
    setBusy(true);
    try {
      const added = await importEntries(missing);
      toast.success(t('library.legacy.imported', { count: added }));
      dismiss();
    } catch {
      // Reported by the LibraryProvider; the local copy stays for another try.
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormMessage tone="info">
      <div className="space-y-3">
        <p>{t('library.legacy.text', { blocks: missing.blocks.length, templates: missing.templates.length })}</p>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void handleImport()} disabled={busy} aria-busy={busy}>
            {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
            {t('library.legacy.import')}
          </Button>
          <Button size="sm" variant="outline" onClick={dismiss} disabled={busy}>
            {t('library.legacy.dismiss')}
          </Button>
        </div>
      </div>
    </FormMessage>
  );
}

/** Settings tab "Bibliothek": block and session templates, import/export, reset. */
export function LibrarySettings() {
  const { t } = useTranslation('account');
  const library = useLibrary();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const handleExport = () => {
    downloadTextFile(LIBRARY_EXPORT_FILE_NAME, serializeLibrary({
      v: 1,
      seededLocale: null,
      blocks: library.blocks,
      templates: library.templates,
    }));
  };

  const handleImportFile = async (file: File) => {
    const parsed = parseLibraryFile(await readFileAsText(file).catch(() => ''));
    if (!parsed) {
      toast.error(t('library.importInvalid'));
      return;
    }
    try {
      const added = await library.importEntries(parsed);
      toast.success(t('library.imported', { count: added }));
    } catch {
      // Reported by the LibraryProvider.
    }
  };

  const handleReset = async () => {
    setConfirmReset(false);
    try {
      await library.resetToDefaults();
      toast.success(t('library.resetDone'));
    } catch {
      // Reported by the LibraryProvider.
    }
  };

  return (
    <SettingsSection
      title={t('library.title')}
      description={t('library.description')}
      actions={(
        <>
          <Button variant="outline" onClick={handleExport} disabled={library.status !== 'ready'}>
            <Download aria-hidden="true" />
            {t('library.export')}
          </Button>
          <Button variant="outline" onClick={() => fileInputRef.current?.click()} disabled={library.status !== 'ready'}>
            <Upload aria-hidden="true" />
            {t('library.import')}
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            aria-hidden="true"
            tabIndex={-1}
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file) void handleImportFile(file);
            }}
          />
        </>
      )}
    >
      {library.status === 'loading' && (
        <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
          {t('common.loading')}
        </p>
      )}
      {library.status === 'error' && (
        <FormMessage>
          <div className="flex flex-wrap items-center gap-3">
            <span>{t('library.loadFailed')}</span>
            <Button size="sm" variant="outline" onClick={() => void library.refreshAll()}>
              <RotateCw aria-hidden="true" />
              {t('common.retry')}
            </Button>
          </div>
        </FormMessage>
      )}
      {library.status === 'ready' && (
        <>
          <LegacyLibraryNotice />
          <LibraryList kind="blocks" title={t('library.blocks')} entries={library.blocks} />
          <LibraryList kind="templates" title={t('library.templates')} entries={library.templates} />
          <div>
            <Button variant="outline" onClick={() => setConfirmReset(true)} className="text-destructive-text">
              <RotateCcw aria-hidden="true" />
              {t('library.reset')}
            </Button>
          </div>
        </>
      )}
      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title={t('library.resetTitle')}
        description={t('library.resetDescription')}
        confirmLabel={t('library.resetConfirm')}
        cancelLabel={t('common.cancel')}
        onConfirm={() => void handleReset()}
      />
    </SettingsSection>
  );
}
