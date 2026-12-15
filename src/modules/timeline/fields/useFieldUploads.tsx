/**
 * useFieldUploads — Uploading files into the file fields of one item.
 *
 * Checks each file before it is sent (type by extension, size against the
 * server limit from the auth state, files per field), uploads them one after
 * another and appends each reference to the field as soon as it is stored.
 * Errors become toasts that name the file. Renders one hidden file input that
 * `pickFiles(fieldId)` opens for that field.
 * Used by: BlockPreview (cards) and FieldEditor (details dialog).
 */
import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { isApiError } from '@/lib/api/client';
import { ATTACHMENT_ACCEPT, isAllowedAttachmentName } from '@/lib/api/attachments';
import { formatFileSize, MAX_FILES } from '@/lib/plan-fields';
import { usePlanFields } from '@/modules/planner/planFields';
import type { AttachmentRef } from '@/types/workshop';

/** A file being uploaded, shown as a placeholder chip. */
export interface PendingUpload {
  key: number;
  name: string;
}

interface UseFieldUploadsOptions {
  /** The field's files right now (for the files-per-field limit). */
  getFiles: (fieldId: string) => AttachmentRef[];
  /**
   * Appends a stored file to the field. Must build on the latest state, not on
   * what was rendered: uploads finish later, possibly several before the next
   * render (each would otherwise overwrite the one before).
   */
  addFile: (fieldId: string, file: AttachmentRef) => void;
}

export interface FieldUploads {
  /** Uploads are possible here (a session the person may edit, uploads on). */
  canUpload: boolean;
  /** Files being uploaded per field. */
  pending: Record<string, PendingUpload[]>;
  uploadFiles: (fieldId: string, files: File[]) => Promise<void>;
  /** Opens the file picker for this field (call from a click). */
  pickFiles: (fieldId: string) => void;
  /** The hidden file input; render it once. */
  input: ReactElement | null;
}

let pendingKey = 0;

export const useFieldUploads = ({ getFiles, addFile }: UseFieldUploadsOptions): FieldUploads => {
  const { t, i18n } = useTranslation('fields');
  // Number format of the UI language (no LocaleContext: this also renders outside the app shell).
  const dateLocale = i18n?.language || 'de';
  const { upload, maxUploadBytes } = usePlanFields();
  const canUpload = !!upload && maxUploadBytes > 0;
  const [pending, setPending] = useState<Record<string, PendingUpload[]>>({});
  const inputRef = useRef<HTMLInputElement>(null);
  const targetFieldRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  // Read at the end of each upload: the latest getter sees the latest item.
  const getFilesRef = useRef(getFiles);
  getFilesRef.current = getFiles;
  const addFileRef = useRef(addFile);
  addFileRef.current = addFile;
  const pendingCountRef = useRef<Record<string, number>>({});

  const changePending = (fieldId: string, change: (list: PendingUpload[]) => PendingUpload[]) => {
    if (!mountedRef.current) return;
    setPending((current) => {
      const list = change(current[fieldId] ?? []);
      const { [fieldId]: _previous, ...rest } = current;
      return list.length > 0 ? { ...rest, [fieldId]: list } : rest;
    });
  };

  const reportError = useCallback((error: unknown, name: string) => {
    if (!isApiError(error)) {
      toast.error(t('upload.failed', { name }));
    } else if (error.status === 413) {
      toast.error(t('upload.tooLarge', { name, max: formatFileSize(maxUploadBytes, dateLocale) }));
    } else if (error.status === 422) {
      // The server names the reason (type, empty file, quota) in German.
      toast.error(t('upload.rejected', { name }), { description: error.fields?.file ?? error.message });
    } else if (error.status === 0) {
      toast.error(t('upload.network', { name }));
    } else {
      toast.error(t('upload.failed', { name }));
    }
  }, [t, maxUploadBytes, dateLocale]);

  const uploadFiles = useCallback(async (fieldId: string, files: File[]) => {
    if (!upload || maxUploadBytes <= 0) {
      toast.error(t('upload.off'));
      return;
    }
    for (const file of files) {
      const count = getFilesRef.current(fieldId).length + (pendingCountRef.current[fieldId] ?? 0);
      if (count >= MAX_FILES) {
        toast.error(t('file.limit', { count: MAX_FILES }));
        return;
      }
      if (!isAllowedAttachmentName(file.name)) {
        toast.error(t('upload.typeNotAllowed', { name: file.name }), { description: t('upload.allowedTypes') });
        continue;
      }
      if (file.size > maxUploadBytes) {
        toast.error(t('upload.tooLarge', { name: file.name, max: formatFileSize(maxUploadBytes, dateLocale) }));
        continue;
      }
      if (file.size === 0) {
        toast.error(t('upload.empty', { name: file.name }));
        continue;
      }
      const entry: PendingUpload = { key: ++pendingKey, name: file.name };
      pendingCountRef.current[fieldId] = (pendingCountRef.current[fieldId] ?? 0) + 1;
      changePending(fieldId, (list) => [...list, entry]);
      try {
        const ref = await upload(file);
        addFileRef.current(fieldId, ref);
      } catch (error) {
        if (!(error instanceof DOMException && error.name === 'AbortError')) reportError(error, file.name);
      } finally {
        pendingCountRef.current[fieldId] = Math.max(0, (pendingCountRef.current[fieldId] ?? 1) - 1);
        changePending(fieldId, (list) => list.filter((item) => item.key !== entry.key));
      }
    }
  }, [upload, maxUploadBytes, t, dateLocale, reportError]);

  const pickFiles = useCallback((fieldId: string) => {
    targetFieldRef.current = fieldId;
    inputRef.current?.click();
  }, []);

  const input = canUpload ? (
    <input
      ref={inputRef}
      type="file"
      multiple
      accept={ATTACHMENT_ACCEPT}
      className="hidden"
      tabIndex={-1}
      aria-hidden="true"
      data-field-file-input=""
      // The programmatic click bubbles through React like any other: not to the card.
      onClick={(event) => event.stopPropagation()}
      onChange={(event) => {
        const files = Array.from(event.target.files ?? []);
        const fieldId = targetFieldRef.current;
        event.target.value = '';
        if (fieldId && files.length > 0) void uploadFiles(fieldId, files);
      }}
    />
  ) : null;

  return { canUpload, pending, uploadFiles, pickFiles, input };
};
