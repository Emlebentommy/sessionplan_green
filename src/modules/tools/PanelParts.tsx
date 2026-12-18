/**
 * PanelParts — the building blocks every tool panel is made of
 * (SIDEBAR_SPEC §3.3): header (back link, h2 title with an optional count,
 * one-line subline, close button), the scrolling body, the fixed footer,
 * sticky section headings, one-tab-stop lists (roving focus, §7.2), the row
 * a list is made of, and the search field of long lists.
 */
import { useEffect, useId, useRef, type ChangeEvent, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Search, X } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { cn } from '@/lib/utils';
import { useRovingFocus } from './useRovingFocus';
import { useToolsPanelEnv } from './panelEnv';
import type { ToolId } from './toolsLayout';

// ── Header, body, footer ──────────────────────────────────────────────────────

export interface PanelHeaderProps {
  tool: ToolId;
  title: string;
  titleId: string;
  /** Muted count next to the title (Mitwirkende). */
  count?: number;
  countLabel?: string;
  subline?: string;
  /** Detail view: the back link above the title („Zurück zu Mitwirkende“). */
  back?: { label: string; onClick: () => void };
  /** Accessible name of ✕ („Hinzufügen schließen“); the setup dialog shows „Fertig“ instead (`done`). */
  closeLabel: string;
  onClose: () => void;
  closeVariant?: 'x' | 'done';
  doneLabel?: string;
  /** The title takes the focus when it mounts (detail views). */
  focusTitle?: boolean;
}

export const PanelHeader = ({
  tool,
  title,
  titleId,
  count,
  countLabel,
  subline,
  back,
  closeLabel,
  onClose,
  closeVariant = 'x',
  doneLabel,
  focusTitle = false,
}: PanelHeaderProps) => {
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => {
    if (!focusTitle) return;
    const frame = window.requestAnimationFrame(() => titleRef.current?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frame);
  }, [focusTitle]);

  return (
    <div className="tools-panel-header flex shrink-0 items-start gap-2 border-b border-border/70 px-3 pb-2 pt-2.5" data-panel-header={tool}>
      <div className="min-w-0 flex-1">
        {back && (
          <button
            type="button"
            onClick={back.onClick}
            className="ui-focus tools-back-link -ml-1 mb-0.5 inline-flex items-center gap-1 rounded px-1 text-xs font-medium text-muted-foreground hover:text-foreground"
            aria-label={back.label}
            data-panel-back=""
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span aria-hidden="true">{back.label}</span>
          </button>
        )}
        <h2 ref={titleRef} id={titleId} tabIndex={-1} className="flex min-w-0 items-baseline gap-2 text-base font-semibold leading-6 outline-none">
          <span className="truncate">{title}</span>
          {count !== undefined && (
            <span className="shrink-0 text-sm font-normal text-muted-foreground">
              <span aria-hidden="true">{count}</span>
              {countLabel && <span className="sr-only">{countLabel}</span>}
            </span>
          )}
        </h2>
        {subline && <p className="mt-0.5 text-xs text-muted-foreground">{subline}</p>}
      </div>
      {closeVariant === 'done' ? (
        <Button type="button" size="sm" variant="ghost" onClick={onClose} className="shrink-0 font-semibold" data-panel-close="">
          {doneLabel}
        </Button>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onClose}
          aria-label={closeLabel}
          title={closeLabel}
          className="tools-icon-button h-8 w-8 shrink-0 text-muted-foreground"
          data-panel-close=""
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      )}
    </div>
  );
};

export const PanelBody = ({ children, className }: { children: ReactNode; className?: string }) => {
  const { active } = useToolsPanelEnv();
  return (
    <div
      data-panel-body=""
      // Panel drags scroll this body only while the pointer is over it (useDragHandlers).
      data-tools-scroll={active ? '' : undefined}
      className={cn('tools-panel-body min-h-0 flex-1 overflow-y-auto overscroll-contain scrollbar-thin', className)}
    >
      {children}
    </div>
  );
};

export const PanelFooter = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div data-panel-footer="" className={cn('tools-panel-footer flex shrink-0 items-center gap-2 border-t border-border/70 px-3 py-2', className)}>
    {children}
  </div>
);

// ── Sections and lists ────────────────────────────────────────────────────────

export const PanelSectionHeading = ({
  id,
  section,
  children,
  action,
}: {
  id: string;
  /** `data-panel-section`: „Kategorien bearbeiten“ scrolls to it. */
  section?: string;
  children: ReactNode;
  action?: ReactNode;
}) => (
  <div className="tools-section-heading sticky top-0 z-[2] flex items-center gap-2 bg-card px-3 pb-1 pt-3">
    <h3
      id={id}
      data-panel-section={section}
      tabIndex={section ? -1 : undefined}
      className="min-w-0 flex-1 truncate text-xs font-semibold uppercase tracking-wide text-muted-foreground outline-none focus-visible:text-foreground"
    >
      {children}
    </h3>
    {action}
  </div>
);

/** The rows of one list share one tab stop: ↑/↓, Home/End; → reaches a row's „…“, ← goes back; Shift+F10 opens it. */
export const ToolList = ({
  labelledBy,
  children,
  className,
  as = 'ul',
}: {
  labelledBy?: string;
  children: ReactNode;
  className?: string;
  /** `div` for lists made of groups (Mitwirkende with teams). */
  as?: 'ul' | 'div';
}) => {
  const roving = useRovingFocus<HTMLElement>({
    orientation: 'vertical',
    itemSelector: '[data-tool-row]',
    secondarySelector: '[data-row-menu-trigger]',
    rowSelector: '[data-tool-item]',
  });
  const Tag = as;
  return (
    <Tag
      ref={(node: HTMLElement | null) => {
        roving.ref.current = node;
      }}
      aria-labelledby={labelledBy}
      data-roving-list=""
      onKeyDown={roving.onKeyDown}
      onFocus={roving.onFocus}
      className={cn('tools-list px-1.5', className)}
    >
      {children}
    </Tag>
  );
};

/** One entry of a list: the row (a button) and its „…“ menu. */
export const ToolItem = ({
  children,
  className,
  as = 'li',
  attributes,
}: {
  children: ReactNode;
  className?: string;
  as?: 'li' | 'div';
  attributes?: Record<string, string | undefined>;
}) => {
  const Tag = as;
  return (
    <Tag data-tool-item="" className={cn('tools-item group/row relative flex min-w-0 items-center', className)} {...attributes}>
      {children}
    </Tag>
  );
};

// ── Search of long lists ──────────────────────────────────────────────────────

export const PanelSearch = ({
  value,
  onChange,
  placeholder,
  controls,
  count,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  /** The list the search filters. */
  controls: string;
  /** Hits while a query is typed (announced politely). */
  count: number | null;
}) => {
  const { t } = useTranslation('common');
  const { announce } = useToolsPanelEnv();
  const id = useId();
  const announced = useRef<string>('');
  useEffect(() => {
    if (count === null || value.trim() === '') return;
    const text = t('tools.searchCount', { count });
    if (text === announced.current) return;
    announced.current = text;
    const timer = window.setTimeout(() => announce(text), 400);
    return () => window.clearTimeout(timer);
  }, [count, value, announce, t]);

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // Rule 2 of Escape: a search with text is emptied first (the focus stays).
    if (event.key !== 'Escape' || event.nativeEvent.isComposing || value === '') return;
    event.preventDefault();
    onChange('');
  };

  return (
    <div className="relative px-3 pt-2">
      <label htmlFor={id} className="sr-only">{placeholder}</label>
      <Search className="pointer-events-none absolute left-5 top-1/2 mt-1 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
      <input
        id={id}
        type="search"
        value={value}
        placeholder={placeholder}
        aria-controls={controls}
        autoComplete="off"
        onChange={(event: ChangeEvent<HTMLInputElement>) => onChange(event.target.value)}
        onKeyDown={handleKeyDown}
        className="ui-focus h-8 w-full rounded-md border border-input bg-background pl-7 pr-2 text-sm placeholder:text-muted-foreground [@media(pointer:coarse)]:h-11"
        data-tools-search=""
      />
    </div>
  );
};
