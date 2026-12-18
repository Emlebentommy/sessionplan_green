/**
 * rowFocus — where the focus goes after an entry of a row's „…“ menu
 * (RowMenu `focusAfter`): the neighbouring row after deleting, the row's
 * own button after moving it.
 */

const isUsableRow = (element: Element | null): element is HTMLElement =>
  element instanceof HTMLElement && !element.closest('[hidden]');

/**
 * „Löschen“ from a row menu: the next row of the same list, else the previous
 * one, else the first element matching `fallback` in the panel.
 */
export const neighbourRowFocus = (fallback: string) => (trigger: HTMLElement | null): (() => void) => {
  const item = trigger?.closest('[data-tool-item]') ?? null;
  const list = item?.closest('[data-roving-list]') ?? null;
  const panel = item?.closest('[data-tool-panel-section]') ?? null;
  let target: HTMLElement | null = null;
  if (item && list) {
    const rows = Array.from(list.querySelectorAll('[data-tool-row]')).filter(isUsableRow);
    const own = item.querySelector('[data-tool-row]');
    const index = own ? rows.indexOf(own as HTMLElement) : -1;
    target = (index >= 0 ? rows[index + 1] ?? rows[index - 1] : null) ?? null;
  }
  return () => {
    if (target?.isConnected) {
      target.focus();
      return;
    }
    const element = panel?.querySelector<HTMLElement>(fallback) ?? null;
    element?.focus();
  };
};

/** The row's own button after the menu closed (e.g. a field moved up or down). */
export const ownRowFocus = (rowSelector: string) => (trigger: HTMLElement | null): (() => void) => {
  const panel = trigger?.closest('[data-tool-panel-section]') ?? null;
  return () => panel?.querySelector<HTMLElement>(rowSelector)?.focus();
};
