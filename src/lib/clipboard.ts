/**
 * clipboard — copy text for the person (links, server addresses, tokens,
 * commands). Used by the share dialog, the settings and the AI connection.
 */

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
    textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    document.body.removeChild(textarea);
    return ok;
  }
};
