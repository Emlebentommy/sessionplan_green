import { useState, type DragEvent, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2, Plus, X } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { fileKind, formatFileSize, MAX_FILES } from '@/lib/plan-fields';
import { usePlanFields } from '@/modules/planner/planFields';
import type { AttachmentRef } from '@/types/workshop';
import { FILE_KIND_ICONS } from './fieldIcons';
import type { PendingUpload } from './useFieldUploads';

interface FileFieldValueProps {
  fieldName: string;
  files: AttachmentRef[];
  /** Files being uploaded into this field (spinner chips). */
  pending?: PendingUpload[];
  /** Without it the files are only shown (read-only, phones). */
  onChange?: (files: AttachmentRef[]) => void;
  /** Opens the file picker; absent when nothing can be uploaded here. */
  onPick?: () => void;
  /** Files dropped onto the chips; absent when nothing can be uploaded here. */
  onDropFiles?: (files: File[]) => void;
  className?: string;
}

const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files');

/** Fetches a file the way a click on its link would, but reports a file that is gone instead of a broken download. */
const download = async (event: MouseEvent<HTMLAnchorElement>, href: string, name: string, missing: string) => {
  event.preventDefault();
  try {
    const response = await fetch(href, { method: 'HEAD', credentials: 'same-origin', cache: 'no-store' });
    if (response.status === 404) {
      toast.error(missing);
      return;
    }
  } catch {
    // No answer to the check: let the browser try the download itself.
  }
  const link = document.createElement('a');
  link.href = href;
  link.download = name;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
};

/**
 * The files of a field as chips (type icon, name, size). A chip downloads its
 * file where the planner can reach the files (session, public link); a
 * snapshot link carries only the names. While editable: "+" opens the file
 * picker, "×" removes a file from the field (the server releases it after
 * saving), files can be dropped onto the chips, and uploads show as spinner
 * chips. `data-file-drop-zone` keeps such drops from importing a plan.
 */
export const FileFieldValue = ({ fieldName, files, pending = [], onChange, onPick, onDropFiles, className }: FileFieldValueProps) => {
  const { t, i18n } = useTranslation('fields');
  // Number format of the UI language (no LocaleContext: this also renders outside the app shell).
  const dateLocale = i18n?.language || 'de';
  const { attachmentHref } = usePlanFields();
  const [dragOver, setDragOver] = useState(false);
  const canAdd = !!onChange && !!onPick && files.length + pending.length < MAX_FILES;

  return (
    <ul
      className={cn('flex flex-wrap items-center gap-1.5 rounded-md [@media(pointer:coarse)]:gap-2.5', dragOver && 'ring-2 ring-primary/50', className)}
      aria-label={fieldName}
      {...(onDropFiles && {
        'data-file-drop-zone': '',
        onDragOver: (event: DragEvent<HTMLUListElement>) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = 'copy';
          setDragOver(true);
        },
        onDragLeave: () => setDragOver(false),
        onDrop: (event: DragEvent<HTMLUListElement>) => {
          if (!carriesFiles(event)) return;
          event.preventDefault();
          event.stopPropagation();
          setDragOver(false);
          onDropFiles(Array.from(event.dataTransfer.files));
        },
      })}
    >
      {files.map((file, index) => {
        const Icon = FILE_KIND_ICONS[fileKind(file.name)];
        const size = formatFileSize(file.size, dateLocale);
        const href = attachmentHref(file);
        const content = (
          <>
            <Icon className="h-3 w-3 shrink-0 print:hidden" aria-hidden="true" />
            <span className="truncate">{file.name}</span>
            <span className="shrink-0 text-muted-foreground">{size}</span>
          </>
        );
        const chipClass = 'inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border bg-background/60 px-1.5 py-0.5 text-xs';
        return (
          <li key={`${index}-${file.attachmentId}`} className="inline-flex min-w-0 max-w-full items-center">
            {href ? (
              <a
                href={href}
                download={file.name}
                title={t('file.download', { name: file.name, size })}
                aria-label={t('file.download', { name: file.name, size })}
                onClick={(event) => {
                  event.stopPropagation();
                  void download(event, href, file.name, t('file.missing', { name: file.name }));
                }}
                className={cn(chipClass, 'ui-focus text-foreground hover:bg-accent')}
              >
                {content}
              </a>
            ) : (
              <span className={cn(chipClass, 'text-foreground')} title={t('file.snapshotOnly')}>
                {content}
              </span>
            )}
            {onChange && (
              <button
                type="button"
                aria-label={t('file.remove', { name: file.name })}
                title={t('file.remove', { name: file.name })}
                onClick={(event) => {
                  event.stopPropagation();
                  onChange(files.filter((_, i) => i !== index));
                }}
                className="ui-focus -ml-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground print:hidden [@media(pointer:coarse)]:ml-0 [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9"
              >
                <X className="h-3 w-3" aria-hidden="true" />
              </button>
            )}
          </li>
        );
      })}
      {pending.map((upload) => (
        <li key={upload.key} className="inline-flex min-w-0 max-w-full print:hidden">
          <span
            role="status"
            className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md border border-dashed px-1.5 py-0.5 text-xs text-muted-foreground"
          >
            <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" />
            <span className="truncate">{t('file.uploading', { name: upload.name })}</span>
          </span>
        </li>
      ))}
      {canAdd && (
        <li className="inline-flex print:hidden">
          <button
            type="button"
            aria-label={t('file.addTo', { name: fieldName })}
            title={t('file.addTo', { name: fieldName })}
            onClick={(event) => {
              event.stopPropagation();
              onPick?.();
            }}
            className="ui-focus inline-flex h-5 w-5 items-center justify-center rounded border border-dashed border-muted-foreground/40 text-muted-foreground hover:border-muted-foreground hover:text-foreground [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
          </button>
        </li>
      )}
    </ul>
  );
};
