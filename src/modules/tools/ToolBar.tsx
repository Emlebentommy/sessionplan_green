/**
 * ToolBar — the planner's labelled tool bar (SIDEBAR_SPEC §3.2, §15.2):
 * „Hinzufügen“, „Mitwirkende“ and, set apart, „Einrichten“, plus
 * „Werkzeugleiste einklappen“ as its last item. Left from lg (72 px, full
 * height), at the bottom below lg. One tab stop with roving arrows
 * (Home/End); each button is a disclosure for its panel (`aria-expanded`,
 * `aria-controls`; below lg „Einrichten“ opens a dialog). Escape in the bar
 * closes the open panel; it never collapses the bar.
 *
 * Collapsed (by hand only), the bar gives way to a slim handle at the left
 * edge (lg) or a small round button bottom left (below lg) that brings it back.
 */
import type { KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, PanelLeftClose, PanelLeftOpen, SlidersHorizontal, SquarePlus, Users, Wrench, type LucideIcon } from 'lucide-react';
import { useShortcutLabels } from '@/hooks/useShortcutLabels';
import type { ShortcutId } from '@/lib/keyboard-shortcuts';
import { cn } from '@/lib/utils';
import { useRovingFocus } from './useRovingFocus';
import type { ToolId } from './toolsLayout';
import type { ToolsState } from './useToolsState';

interface ToolDefinition {
  id: ToolId;
  icon: LucideIcon;
  labelKey: string;
  nameKey: string;
  tooltipKey: string;
  shortcut: ShortcutId;
}

const TOOLS: readonly ToolDefinition[] = [
  { id: 'add', icon: SquarePlus, labelKey: 'tools.add.label', nameKey: 'tools.add.label', tooltipKey: 'tools.add.tooltip', shortcut: 'openAddTool' },
  { id: 'people', icon: Users, labelKey: 'tools.people.label', nameKey: 'tools.people.label', tooltipKey: 'tools.people.tooltip', shortcut: 'openPeopleTool' },
  { id: 'setup', icon: SlidersHorizontal, labelKey: 'tools.setup.label', nameKey: 'tools.setup.name', tooltipKey: 'tools.setup.tooltip', shortcut: 'openSetupTool' },
];

export const TOOL_BAR_ID = 'planner-tool-bar';

interface ToolBarProps {
  tools: ToolsState;
  /** ≥ lg: left, vertical; below: bottom, horizontal. */
  isLg: boolean;
  /** Below md: icon above label. */
  isPhone: boolean;
  /** The on-screen keyboard is up (coarse pointer, a field focused): the bottom bar steps aside. */
  keyboardOpen?: boolean;
}

export const ToolBar = ({ tools, isLg, isPhone, keyboardOpen = false }: ToolBarProps) => {
  const { t } = useTranslation('common');
  const { withHint, hintAttrs } = useShortcutLabels();
  const orientation = isLg ? 'vertical' : 'horizontal';
  const roving = useRovingFocus<HTMLDivElement>({ orientation, itemSelector: '[data-toolbar-item]' });

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    roving.onKeyDown(event);
    if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return;
    // Rule 4 of Escape: the open panel closes (the bar itself never collapses by Escape).
    if (!tools.active) return;
    event.preventDefault();
    tools.close({ focusTool: true });
  };

  return (
    <div
      ref={roving.ref}
      id={TOOL_BAR_ID}
      role="toolbar"
      aria-label={t('tools.barLabel')}
      aria-orientation={orientation}
      hidden={tools.collapsed || (!isLg && keyboardOpen)}
      onKeyDown={handleKeyDown}
      onFocus={roving.onFocus}
      data-tools-bar={isLg ? 'side' : 'bottom'}
      className={cn('tools-bar print:hidden', isLg ? 'tools-bar--side' : 'tools-bar--bottom', isPhone && 'tools-bar--phone')}
    >
      {TOOLS.map((tool, index) => {
        const Icon = tool.icon;
        const active = tools.active === tool.id;
        const opensDialog = tool.id === 'setup' && !isLg;
        const name = t(tool.nameKey);
        return (
          <div key={tool.id} className={cn('tools-bar-slot', index === 2 && 'tools-bar-slot--setup')}>
            {index === 2 && <span aria-hidden="true" className="tools-bar-divider" />}
            <button
              type="button"
              data-planner-tool={tool.id}
              data-toolbar-item=""
              aria-label={name}
              aria-expanded={active}
              aria-controls={opensDialog ? undefined : `tool-panel-${tool.id}`}
              aria-haspopup={opensDialog ? 'dialog' : undefined}
              title={withHint(t(tool.tooltipKey), tool.shortcut)}
              {...hintAttrs(tool.shortcut)}
              // A click without pointer (`detail` 0) comes from Enter or Space: the focus goes into the panel.
              onClick={(event) => tools.toggle(tool.id, { keyboard: event.detail === 0 })}
              className={cn('tools-bar-item ui-focus', active && 'is-active')}
            >
              <Icon className="tools-bar-icon" aria-hidden="true" />
              <span className="tools-bar-label" aria-hidden="true">{t(tool.labelKey)}</span>
            </button>
          </div>
        );
      })}
      <div className="tools-bar-slot tools-bar-slot--collapse">
        <button
          type="button"
          data-toolbar-item=""
          data-tools-collapse=""
          aria-label={t('tools.collapse')}
          title={t('tools.collapse')}
          onClick={tools.collapse}
          className="tools-bar-collapse ui-focus"
        >
          {isLg ? <PanelLeftClose className="h-4 w-4" aria-hidden="true" /> : <ChevronDown className="h-4 w-4" aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
};

/** The collapsed bar's way back: a handle at the left edge (lg) or a round button bottom left (below lg). */
export const ToolBarExpandButton = ({ tools, isLg }: { tools: ToolsState; isLg: boolean }) => {
  const { t } = useTranslation('common');
  if (!tools.collapsed) return null;
  const Icon = isLg ? PanelLeftOpen : Wrench;
  return (
    <button
      type="button"
      data-tools-expand=""
      aria-label={t('tools.expand')}
      title={t('tools.expand')}
      aria-expanded={false}
      aria-controls={TOOL_BAR_ID}
      onClick={tools.expand}
      className={cn('tools-expand ui-focus print:hidden', isLg ? 'tools-expand--side' : 'tools-expand--floating')}
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
    </button>
  );
};
