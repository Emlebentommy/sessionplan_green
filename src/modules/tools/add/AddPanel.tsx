/**
 * AddPanel — „Hinzufügen“ (SIDEBAR_SPEC §3.4): the one place that brings
 * something into the plan. Blocks by category (stripe, default duration,
 * keys 1–9) and „Ohne Kategorie“, the structure tiles Gruppe and Breakout,
 * every block template of the library, and „Vorlagen verwalten“. A click
 * appends at the end of the active day and the panel stays open; from lg a
 * row can be dragged to a place in the plan. A search appears for long
 * lists (categories + templates ≥ 20).
 */
import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { ArrowRight, FolderPlus, Pencil, Plus, SquareSplitHorizontal } from 'lucide-react';
import { CategoryStripe } from '@/components/atoms/CategoryStripe';
import { Button } from '@/components/primitives/button';
import { useLibrary } from '@/contexts/LibraryContext';
import { useShortcutLabels } from '@/hooks/useShortcutLabels';
import { normalizePersonSearch } from '@/lib/people';
import { settingsPath } from '@/lib/routes';
import { getBlockTypeName, isValidDefaultDuration } from '@/lib/workshopUtils';
import type { BlockTemplate } from '@/lib/libraryApi';
import type { BlockType, WorkshopItem } from '@/types/workshop';
import { useToolsPanelEnv } from '../panelEnv';
import { PanelBody, PanelHeader, PanelSearch, PanelSectionHeading, ToolItem, ToolList } from '../PanelParts';
import { categoryDragId, structureDragId, templateDragId } from '../toolsLayout';
import { DraggableToolRow } from './AddRows';

/** Categories + templates from which „Hinzufügen“ offers a search. */
export const ADD_SEARCH_THRESHOLD = 20;

export interface AddPanelProps {
  blockTypes: BlockType[];
  /** Each returns the new item (or null when nothing was added); the panel shows and announces it. */
  onAddBlockOfType: (blockTypeId: string) => WorkshopItem | null;
  onAddBlock: () => WorkshopItem | null;
  onAddGroup: () => WorkshopItem | null;
  onAddBreakout: () => WorkshopItem | null;
  onAddFromLibrary: (item: WorkshopItem) => WorkshopItem | null;
  /** Shows and announces an appended item. */
  onAppended: (item: WorkshopItem) => void;
  /** „Kategorien bearbeiten“: Session einrichten at its categories. */
  onEditCategories: () => void;
}

const matches = (name: string, query: string) => query === '' || normalizePersonSearch(name).includes(query);

export const AddPanel = ({
  blockTypes,
  onAddBlockOfType,
  onAddBlock,
  onAddGroup,
  onAddBreakout,
  onAddFromLibrary,
  onAppended,
  onEditCategories,
}: AddPanelProps) => {
  const { t } = useTranslation('common');
  const { withHint, hintAttrs } = useShortcutLabels();
  const env = useToolsPanelEnv();
  const { active, dragEnabled, isLg, finePointer } = env;
  const { blocks, isLoadingBlocks, status, refreshBlocks } = useLibrary();
  const titleId = useId();
  const blocksId = useId();
  const structureId = useId();
  const templatesId = useId();
  const listId = useId();
  const [query, setQuery] = useState('');

  // The library is fetched afresh whenever the panel opens; a search empties when it closes.
  useEffect(() => {
    if (active) void refreshBlocks();
    else setQuery('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const searchShown = blockTypes.length + blocks.length >= ADD_SEARCH_THRESHOLD || query !== '';
  const normalized = normalizePersonSearch(query);
  const shownCategories = useMemo(
    () => blockTypes.map((type, index) => ({ type, index, name: getBlockTypeName(type, t) })).filter(({ name }) => matches(name, normalized)),
    [blockTypes, normalized, t],
  );
  const shownTemplates = useMemo(() => blocks.filter((block) => matches(block.name, normalized)), [blocks, normalized]);
  const searching = normalized !== '';
  const noCategoryShown = !searching || matches(t('tools.add.noCategory'), normalized);
  const structureShown = !searching;
  const hitCount = shownCategories.length + shownTemplates.length + (searching && noCategoryShown ? 1 : 0);

  const append = (create: () => WorkshopItem | null) => {
    const item = create();
    if (item) onAppended(item);
  };

  const subline = isLg
    ? t(finePointer ? 'tools.add.hint' : 'tools.add.hintTouchLg')
    : t(finePointer ? 'tools.add.hintNarrow' : 'tools.add.hintTouch');

  const categoryTitle = (name: string, minutes: number | null) => {
    if (!isLg) return minutes !== null ? t('tools.add.rowTitleNarrow', { name, minutes }) : name;
    return minutes !== null ? t('tools.add.rowTitle', { name, minutes }) : t('tools.add.rowTitleNoDuration', { name });
  };
  const templateTitle = (block: BlockTemplate) => (isLg
    ? t('tools.add.templateTitle', { name: block.name, minutes: block.item.duration })
    : t('tools.add.rowTitleNarrow', { name: block.name, minutes: block.item.duration }));

  return (
    <>
      <PanelHeader
        tool="add"
        title={t('tools.add.label')}
        titleId={titleId}
        subline={subline}
        closeLabel={t('tools.add.close')}
        onClose={env.close}
      />
      {searchShown && (
        <PanelSearch
          value={query}
          onChange={setQuery}
          placeholder={t('tools.add.search')}
          controls={listId}
          count={searching ? hitCount : null}
        />
      )}
      <PanelBody>
        <div id={listId} className="pb-3">
          {searching && hitCount === 0 && (
            <p className="px-3 py-3 text-sm text-muted-foreground" role="status">{t('tools.add.noMatch')}</p>
          )}

          {(shownCategories.length > 0 || noCategoryShown) && (
            <section aria-labelledby={blocksId}>
              <PanelSectionHeading
                id={blocksId}
                action={(
                  <Button
                    type="button"
                    variant="link"
                    size="none"
                    onClick={onEditCategories}
                    className="h-auto shrink-0 gap-1 px-0 text-xs font-medium normal-case tracking-normal"
                    data-edit-categories=""
                  >
                    <Pencil className="h-3 w-3" aria-hidden="true" />
                    {t('tools.add.editCategories')}
                  </Button>
                )}
              >
                {t('tools.add.blocks')}
              </PanelSectionHeading>
              <ToolList labelledBy={blocksId}>
                {shownCategories.map(({ type, index, name }) => {
                  const minutes = isValidDefaultDuration(type.defaultDuration) ? type.defaultDuration : null;
                  const digit = index < 9 ? index + 1 : undefined;
                  const title = categoryTitle(name, minutes);
                  return (
                    <ToolItem key={type.id} attributes={{ 'data-category-id': type.id }}>
                      <DraggableToolRow
                        dragId={categoryDragId(type.id)}
                        dragData={{ type: 'blocktype', blockType: type }}
                        dragEnabled={dragEnabled}
                        onAppend={() => append(() => onAddBlockOfType(type.id))}
                        label={minutes !== null ? t('tools.add.categoryAria', { name, minutes }) : t('tools.add.categoryAriaNoDuration', { name })}
                        title={digit ? withHint(title, 'addBlockOfType', digit) : title}
                        attributes={{ 'data-category-id': type.id, ...(digit ? hintAttrs('addBlockOfType', digit) : {}) }}
                        className="pl-3"
                      >
                        <CategoryStripe color={type.color} />
                        <span className="min-w-0 flex-1 truncate" data-row-name="">{name}</span>
                        {minutes !== null && (
                          <span className="shrink-0 text-xs tabular-nums text-muted-foreground" data-default-duration={minutes}>
                            {t('units.minutes', { count: minutes })}
                          </span>
                        )}
                        <Plus className="tools-row-plus h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      </DraggableToolRow>
                    </ToolItem>
                  );
                })}
                {noCategoryShown && (
                  <ToolItem>
                    <DraggableToolRow
                      dragId={structureDragId('new-block')}
                      dragData={{ type: 'new-block' }}
                      dragEnabled={dragEnabled}
                      onAppend={() => append(onAddBlock)}
                      label={t('tools.add.noCategoryAria')}
                      title={withHint(isLg ? t('tools.add.noCategoryTitle') : t('tools.add.noCategory'), 'addBlock')}
                      attributes={{ 'data-no-category': '', ...hintAttrs('addBlock') }}
                      className="pl-3 text-muted-foreground"
                    >
                      <span aria-hidden="true" className="tools-no-category-stripe" />
                      <span className="min-w-0 flex-1 truncate" data-row-name="">{t('tools.add.noCategory')}</span>
                      <Plus className="tools-row-plus h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    </DraggableToolRow>
                  </ToolItem>
                )}
              </ToolList>
            </section>
          )}

          {structureShown && (
            <section aria-labelledby={structureId}>
              <PanelSectionHeading id={structureId}>{t('tools.add.structure')}</PanelSectionHeading>
              <ToolList labelledBy={structureId} className="grid grid-cols-2 gap-1.5 px-3">
                <ToolItem>
                  <DraggableToolRow
                    dragId={structureDragId('new-group')}
                    dragData={{ type: 'new-group' }}
                    dragEnabled={dragEnabled}
                    onAppend={() => append(onAddGroup)}
                    label={t('tools.add.groupAria')}
                    title={withHint(t('tools.add.groupTitle'), 'addGroup')}
                    attributes={{ 'data-structure': 'group', ...hintAttrs('addGroup') }}
                    className="tools-structure-tile tools-structure-tile--group justify-center"
                  >
                    <FolderPlus className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate" data-row-name="">{t('tools.add.group')}</span>
                  </DraggableToolRow>
                </ToolItem>
                <ToolItem>
                  <DraggableToolRow
                    dragId={structureDragId('new-breakout')}
                    dragData={{ type: 'new-breakout' }}
                    dragEnabled={dragEnabled}
                    onAppend={() => append(onAddBreakout)}
                    label={t('tools.add.breakoutAria')}
                    title={withHint(t('tools.add.breakoutTitle'), 'addBreakout')}
                    attributes={{ 'data-structure': 'breakout', ...hintAttrs('addBreakout') }}
                    className="tools-structure-tile tools-structure-tile--breakout justify-center"
                  >
                    <SquareSplitHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span className="truncate" data-row-name="">{t('tools.add.breakout')}</span>
                  </DraggableToolRow>
                </ToolItem>
              </ToolList>
            </section>
          )}

          {(!searching || shownTemplates.length > 0) && (
            <section aria-labelledby={templatesId}>
              <PanelSectionHeading id={templatesId}>{t('tools.add.templates')}</PanelSectionHeading>
              {isLoadingBlocks && blocks.length === 0 ? (
                <p className="px-3 py-1.5 text-sm text-muted-foreground" role="status">{t('tools.add.templatesLoading')}</p>
              ) : status === 'error' && blocks.length === 0 ? (
                <div className="space-y-1 px-3 py-1.5 text-sm text-muted-foreground">
                  <p>{t('tools.add.templatesFailed')}</p>
                  <Button type="button" variant="link" size="none" className="h-auto px-0 text-sm" onClick={() => void refreshBlocks()}>
                    {t('tools.retry')}
                  </Button>
                </div>
              ) : blocks.length === 0 ? (
                <p className="px-3 py-1.5 text-sm text-muted-foreground">{t('tools.add.templatesEmpty')}</p>
              ) : (
                <ToolList labelledBy={templatesId}>
                  {shownTemplates.map((block) => (
                    <ToolItem key={block.id} attributes={{ 'data-template-id': block.id }}>
                      <DraggableToolRow
                        dragId={templateDragId(block.id)}
                        dragData={{ type: 'library', item: block.item }}
                        dragEnabled={dragEnabled}
                        onAppend={() => append(() => onAddFromLibrary(block.item))}
                        label={t('tools.add.templateAria', { name: block.name, minutes: block.item.duration })}
                        title={templateTitle(block)}
                        attributes={{ 'data-template-id': block.id }}
                        className="pl-3"
                      >
                        {block.item.type === 'group' && <FolderPlus className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
                        <span className="min-w-0 flex-1 truncate" data-row-name="">{block.name}</span>
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{t('units.minutes', { count: block.item.duration })}</span>
                        <Plus className="tools-row-plus h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                      </DraggableToolRow>
                    </ToolItem>
                  ))}
                </ToolList>
              )}
            </section>
          )}

          <div className="px-3 pt-3">
            <Link to={settingsPath('library')} className="ui-focus inline-flex items-center gap-1 rounded text-xs font-medium text-primary-text hover:underline" data-manage-templates="">
              {t('tools.add.manageTemplates')}
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </Link>
          </div>
        </div>
      </PanelBody>
    </>
  );
};
