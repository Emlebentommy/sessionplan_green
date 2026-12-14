/**
 * ai-import — helpers for the AI-assisted session import (sidebar dialog):
 * where the import schema lives and a clipboard helper.
 * Used by: src/modules/sidebar/AiImportPathManual.tsx
 */
import { absoluteUrl } from '@/lib/routes';

/** JSON schema of a session, served by this instance (`public/data/sessionplan.schema.json`). */
export const SCHEMA_PATH = '/data/sessionplan.schema.json';

/** Absolute URL of the import schema, for prompts that are pasted into an external chat. */
export const getSchemaUrl = (): string => absoluteUrl(SCHEMA_PATH);

/**
 * Copy `text` to the clipboard. Resolves to true on success.
 *
 * Tries the modern Clipboard API first, then falls back to a hidden
 * `<textarea>` + `document.execCommand('copy')` for environments where the
 * async API is unavailable or blocked (insecure contexts, older browsers,
 * strict permissions).
 */
export const copyToClipboard = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  }
};
