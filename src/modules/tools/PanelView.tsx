/**
 * PanelView — a detail view of a tool panel (SIDEBAR_SPEC §3.7): a form
 * that replaces the panel's list, with a back link and the title (which
 * takes the focus when the view opens), the fields, and a fixed footer:
 * „Löschen“ on the left (edit views), „Abbrechen“ and the primary button on
 * the right. Enter in a single-line field submits; Escape anywhere in the
 * view goes back to the list (rule 3 of §7.6), unless an open list of the
 * form (a select, a combobox) takes it first.
 */
import { useId, type FormEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Trash2 } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import type { PanelViewId } from './usePanelViews';
import { useToolsPanelEnv } from './panelEnv';
import { PanelBody, PanelFooter, PanelHeader } from './PanelParts';
import type { ToolId } from './toolsLayout';

interface PanelViewProps {
  tool: ToolId;
  view: PanelViewId;
  title: string;
  /** Name of the list the back link returns to („Mitwirkende“). */
  listName: string;
  /** Back, „Abbrechen“, Escape. */
  onCancel: () => void;
  /** The primary button and Enter. */
  onSubmit: () => void;
  submitLabel: string;
  canSubmit: boolean;
  /** Edit views: „Löschen“ on the left of the footer. */
  onDelete?: () => void;
  /** Without footer (the merge form brings its own buttons). */
  footer?: boolean;
  children: ReactNode;
}

/** Escape inside an open select or combobox list belongs to that list. */
const isOpenList = (target: EventTarget | null): boolean =>
  target instanceof Element
  && !!target.closest('[role="listbox"], [role="combobox"][aria-expanded="true"], [data-state="open"][role="combobox"]');

export const PanelView = ({
  tool,
  view,
  title,
  listName,
  onCancel,
  onSubmit,
  submitLabel,
  canSubmit,
  onDelete,
  footer = true,
  children,
}: PanelViewProps) => {
  const { t } = useTranslation('common');
  const { placement, close } = useToolsPanelEnv();
  const titleId = useId();

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) onSubmit();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (isOpenList(event.target)) return;
    event.preventDefault();
    event.stopPropagation();
    onCancel();
  };

  const closeKey = tool === 'add' ? 'tools.add.close' : tool === 'people' ? 'tools.people.close' : 'tools.setup.close';

  return (
    <form
      aria-labelledby={titleId}
      data-panel-view={view}
      onSubmit={handleSubmit}
      onKeyDown={handleKeyDown}
      className="flex min-h-0 flex-1 flex-col"
      noValidate
    >
      <PanelHeader
        tool={tool}
        title={title}
        titleId={titleId}
        back={{ label: t('tools.back', { panel: listName }), onClick: onCancel }}
        closeLabel={t(closeKey)}
        onClose={close}
        closeVariant={placement === 'dialog' ? 'done' : 'x'}
        doneLabel={t('tools.setup.done')}
        focusTitle
      />
      <PanelBody className="space-y-4 px-3 py-3">{children}</PanelBody>
      {footer && (
        <PanelFooter>
          {onDelete && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onDelete}
              className="gap-1.5 px-2 text-destructive-text hover:bg-destructive/10 hover:text-destructive-text"
              data-panel-delete=""
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              {t('tools.view.delete')}
            </Button>
          )}
          <span className="flex-1" />
          <Button type="button" variant="ghost" size="sm" onClick={onCancel} data-panel-cancel="">
            {t('tools.view.cancel')}
          </Button>
          <Button type="submit" size="sm" disabled={!canSubmit} data-panel-submit="">
            {submitLabel}
          </Button>
        </PanelFooter>
      )}
    </form>
  );
};
