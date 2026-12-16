import { useState, useRef, useEffect, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { BlockType, WorkshopItem, Person, Team, PlanField, type BlockTypeUpdates } from '@/types/workshop';
import { reportLibraryError, type WorkshopTemplate } from '@/lib/libraryApi';
import { showUndoToast } from '@/hooks/useUndoToast';
import { useLibrary } from '@/contexts/LibraryContext';
import { useSidebarSections } from '@/hooks/useSidebarSections';
import { useIsLg } from '@/hooks/use-lg';
import { cn } from '@/lib/utils';
import { DEFAULT_TYPE_COLOR, DEFAULT_PERSON_COLOR } from '@/lib/workshopDefaults';
import { BlockTypesPanel } from './BlockTypesPanel';
import { PersonsPanel } from './PersonsPanel';
import { FieldsPanel } from './FieldsPanel';
import { DEFAULT_PLAN_BUILTINS, type PlanBuiltinFields } from '@/modules/planner/planFields';
import type { BuiltinFieldKey, BuiltinFieldUpdates, NewPlanField, PlanFieldUpdates } from '@/lib/plan-fields';
import { LibraryPanel, TemplatesPanel } from './LibraryAndTemplatesPanel';
import { CollapsedView } from './CollapsedView';
import { SettingsPanel } from './SettingsPanel';
import { SidebarBottomBar, SidebarLogo, MobileCloseButton } from './SidebarBottomBar';
import { SidebarDialogs } from './SidebarDialogs';
import { createModuleLoader, useLoadedModule } from '@/lib/lazy-module';
import { useOptionalAuth } from '@/contexts/AuthContext';
import type { AiConnectSession } from '@/components/ai/AiConnectDialog';

// The AI connection dialog loads when first opened.
const aiConnectDialogLoader = createModuleLoader(() => import('@/components/ai/AiConnectDialog'));

interface SidebarProps {
  blockTypes: BlockType[];
  persons: Person[];
  onAddBlock: (blockTypeId: string) => void;
  onAddGroup: () => void;
  onAddBreakout: () => void;
  onAddFromLibrary: (item: WorkshopItem) => void;
  onLoadTemplate: (template: WorkshopTemplate) => void;
  onAddBlockType: (blockType: Omit<BlockType, 'id'>) => void;
  onUpdateBlockType: (id: string, updates: BlockTypeUpdates) => void;
  onDeleteBlockType: (id: string) => void;
  onAddPerson: (person: Omit<Person, 'id'>) => void;
  onUpdatePerson: (id: string, updates: Partial<Omit<Person, 'id'>>) => void;
  onDeletePerson: (id: string) => void;
  /** The plan's teams and their actions ("Mitwirkende"); without `onAddTeam` no teams are offered. */
  teams?: Team[];
  onAddTeam?: (team: Omit<Team, 'id'>) => void;
  onUpdateTeam?: (id: string, updates: Partial<Omit<Team, 'id'>>) => void;
  onDeleteTeam?: (id: string) => void;
  /** The plan's own fields and their actions ("Felder"); without `onAddField` the section is not shown. */
  fields?: PlanField[];
  /** Notes and material (width, material on/off) and their change; without the change their rows have no actions. */
  builtinFields?: PlanBuiltinFields;
  /** Items with material while it is off (the panel says they are hidden). */
  hiddenMaterialCount?: number;
  onUpdateBuiltinField?: (key: BuiltinFieldKey, updates: BuiltinFieldUpdates) => void;
  onAddField?: (field: NewPlanField) => void;
  onUpdateField?: (id: string, updates: PlanFieldUpdates) => void;
  onMoveField?: (id: string, toIndex: number) => void;
  onDeleteField?: (id: string) => void;
  /** Uploads are on: file fields can be created. */
  canUploadFiles?: boolean;
  /** Most own fields this person may have (fields restricted to others count too); default 20. */
  maxFields?: number;
  /** The session's owner may restrict fields ("Sichtbar für" in the field forms). */
  canChangeFieldVisibility?: boolean;
  /**
   * A short hint when moving a person into this team would let another
   * account read a restricted field (only the owner may); the form then
   * cannot be saved. Absent for the owner.
   */
  personTeamWarning?: (person: Person, teamId: string | null) => string | null;
  showFullPreviewText?: boolean;
  onSetShowFullPreviewText?: (value: boolean) => void;
  playModeSounds?: boolean;
  onSetPlayModeSounds?: (value: boolean) => void;
  timeVisualizationStrip?: boolean;
  onSetTimeVisualizationStrip?: (value: boolean) => void;
  /** „Breite Ansicht“ of the session (for everyone who views it; editors switch it). */
  wideView?: boolean;
  onSetWideView?: (value: boolean) => void;
  onExport?: () => void;
  onExportCsv?: () => void;
  onImport?: (file: File) => Promise<void>;
  /** The open stored session: offers "Mit KI bearbeiten …" while the AI connection (MCP) is on. */
  aiSession?: AiConnectSession | null;
  onSaveAsTemplate?: () => void;
  isOpen: boolean;
  onClose: () => void;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  onOpenKeyboardShortcuts?: () => void;
  /** Opens „Verlauf und Versionen“ of the stored session (editors; on phones the only entry). */
  onOpenHistory?: () => void;
}

export const Sidebar = ({
  blockTypes,
  persons,
  onAddBlock,
  onAddGroup,
  onAddBreakout,
  onAddFromLibrary,
  onLoadTemplate,
  onAddBlockType,
  onUpdateBlockType,
  onDeleteBlockType,
  onAddPerson,
  onUpdatePerson,
  onDeletePerson,
  teams = [],
  onAddTeam,
  onUpdateTeam,
  onDeleteTeam,
  fields = [],
  builtinFields = DEFAULT_PLAN_BUILTINS,
  hiddenMaterialCount = 0,
  onUpdateBuiltinField,
  onAddField,
  onUpdateField,
  onMoveField,
  onDeleteField,
  canUploadFiles = false,
  maxFields,
  canChangeFieldVisibility = false,
  personTeamWarning,
  showFullPreviewText,
  onSetShowFullPreviewText,
  playModeSounds,
  onSetPlayModeSounds,
  timeVisualizationStrip,
  onSetTimeVisualizationStrip,
  wideView,
  onSetWideView,
  onExport,
  onExportCsv,
  onImport,
  aiSession = null,
  onSaveAsTemplate,
  isOpen,
  onClose,
  isCollapsed,
  onToggleCollapse,
  onOpenKeyboardShortcuts,
  onOpenHistory,
}: SidebarProps) => {
  const {
    blocks: library,
    templates,
    isLoadingBlocks,
    isLoadingTemplates,
    refreshBlocks,
    refreshTemplates,
    deleteBlock,
    restoreBlock,
    deleteTemplate,
    restoreTemplate,
  } = useLibrary();

  const { expandedSections, toggleSection, openSection, closeSection } = useSidebarSections({
    onLibraryOpen: refreshBlocks,
    onTemplatesOpen: refreshTemplates,
  });

  const { t } = useTranslation('common');

  const isLg = useIsLg();
  const collapsed = isCollapsed && isLg;

  const [newTypeColor, setNewTypeColor] = useState(DEFAULT_TYPE_COLOR);
  const [showNewTypeForm, setShowNewTypeForm] = useState(false);
  const [newPersonColor, setNewPersonColor] = useState(DEFAULT_PERSON_COLOR);
  const [showNewPersonForm, setShowNewPersonForm] = useState(false);
  const [editingBlockTypeId, setEditingBlockTypeId] = useState<string | null>(null);
  const [editingPersonId, setEditingPersonId] = useState<string | null>(null);
  const [pendingTemplate, setPendingTemplate] = useState<WorkshopTemplate | null>(null);
  const [showAiConnect, setShowAiConnect] = useState(false);
  const AiConnectDialog = useLoadedModule(aiConnectDialogLoader, showAiConnect)?.AiConnectDialog;
  const mcpEnabled = useOptionalAuth()?.mcp.enabled ?? false;

  const settingsRef = useRef<HTMLDivElement>(null);

  const handleSectionClick = useCallback(
    (section: keyof typeof expandedSections) => {
      if (isCollapsed) {
        onToggleCollapse();
        openSection(section);
      } else {
        toggleSection(section);
      }
    },
    [isCollapsed, onToggleCollapse, toggleSection, openSection],
  );

  const handleAddNewType = useCallback(
    (name: string, color: string, defaultDuration: number | null) => {
      onAddBlockType({ name, color, ...(defaultDuration !== null && { defaultDuration }) });
      setShowNewTypeForm(false);
    },
    [onAddBlockType],
  );

  const handleAddNewPerson = useCallback(
    (name: string, color: string, teamId: string | null) => {
      onAddPerson({ name, color, ...(teamId && { teamId }) });
      setShowNewPersonForm(false);
    },
    [onAddPerson],
  );

  // `defaultDuration: null` removes the category's default (new blocks get 15 minutes again).
  const handleSaveBlockType = useCallback(
    (id: string, name: string, color: string, defaultDuration: number | null) => {
      onUpdateBlockType(id, { name, color, defaultDuration });
      setEditingBlockTypeId(null);
    },
    [onUpdateBlockType],
  );

  // `teamId` undefined: the form had no team choice, the team stays; null: no team.
  const handleSavePerson = useCallback(
    (id: string, name: string, color: string, teamId?: string | null) => {
      onUpdatePerson(id, { name, color, ...(teamId !== undefined && { teamId: teamId ?? undefined }) });
      setEditingPersonId(null);
    },
    [onUpdatePerson],
  );

  const handleAddTeam = useCallback(
    (name: string, color: string) => onAddTeam?.({ name, color }),
    [onAddTeam],
  );

  const handleUpdateTeam = useCallback(
    (id: string, name: string, color: string) => onUpdateTeam?.(id, { name, color }),
    [onUpdateTeam],
  );

  // Deleting asks no confirmation: the planner offers Undo instead.
  const handleDeleteBlockType = useCallback(
    (id: string) => {
      onDeleteBlockType(id);
      setEditingBlockTypeId(null);
    },
    [onDeleteBlockType],
  );

  const handleDeletePerson = useCallback(
    (id: string) => {
      onDeletePerson(id);
      setEditingPersonId(null);
    },
    [onDeletePerson],
  );

  // Library and templates live outside the plan's history: their Undo puts the entry back itself.
  const handleDeleteLibraryItem = useCallback(
    async (id: string) => {
      const deleted = await deleteBlock(id).catch(reportLibraryError);
      if (!deleted) return;
      showUndoToast(t('actions.deleted.libraryBlock'), t('actions.undo'), () => {
        restoreBlock(deleted).catch(reportLibraryError);
      });
    },
    [deleteBlock, restoreBlock, t],
  );

  const handleDeleteTemplate = useCallback(
    async (id: string) => {
      const deleted = await deleteTemplate(id).catch(reportLibraryError);
      if (!deleted) return;
      showUndoToast(t('actions.deleted.template'), t('actions.undo'), () => {
        restoreTemplate(deleted).catch(reportLibraryError);
      });
    },
    [deleteTemplate, restoreTemplate, t],
  );

  const handleConfirmLoadTemplate = useCallback(() => {
    if (!pendingTemplate) return;
    onLoadTemplate(pendingTemplate);
    setPendingTemplate(null);
  }, [pendingTemplate, onLoadTemplate]);

  useEffect(() => {
    if (!expandedSections.settings) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target as Node)) {
        closeSection('settings');
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [expandedSections.settings, closeSection]);

  const sidebarRef = useRef<HTMLElement>(null);

  return (
    <>
      {isOpen && (
        <div
          className="fixed inset-0 bg-black/20 z-40 lg:hidden print:hidden"
          onClick={onClose}
        />
      )}

      <aside
        ref={sidebarRef}
        className={cn(
          'fixed left-0 p-0 z-50',
          'bg-card/95 backdrop-blur supports-[backdrop-filter]:bg-card/70 border-r lg:border lg:rounded-r-2xl shadow-sm',
          'transform transition-all duration-200 ease-out',
          'flex flex-col overflow-hidden',
          'print:hidden',
          isOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0',
          collapsed
            ? 'top-[50dvh] -translate-y-1/2 h-auto max-h-[calc(100dvh-1.5rem)] w-16'
            : 'top-0 h-dvh w-72 lg:top-3 lg:h-[calc(100dvh-1.5rem)]',
        )}
      >
        {!collapsed && <SidebarLogo onCollapse={onToggleCollapse} />}
        {!collapsed && (
          <MobileCloseButton onClose={onClose} />
        )}

        <div
          className={cn(
            collapsed ? 'min-h-0 overflow-y-auto scrollbar-thin flex flex-col' : 'flex-1 overflow-y-auto scrollbar-thin flex flex-col pt-3 pb-2',
            'relative',
          )}
          data-nosnippet="true"
          // Person/team drags scroll this list only while the pointer is over it (useDragHandlers).
          data-sidebar-scroll=""
        >
          {expandedSections.settings && !collapsed && (
            <div className="absolute inset-0 bg-background/60 backdrop-blur-[1px] z-10" />
          )}

          {collapsed ? (
            <CollapsedView
              blockTypes={blockTypes}
              onAddBlock={onAddBlock}
              onAddGroup={onAddGroup}
              onAddBreakout={onAddBreakout}
              onExpand={onToggleCollapse}
            />
          ) : (
            <>
              <BlockTypesPanel
                blockTypes={blockTypes}
                isOpen={expandedSections.blockTypes}
                onToggle={() => handleSectionClick('blockTypes')}
                onAddBlock={onAddBlock}
                onAddGroup={onAddGroup}
                onAddBreakout={onAddBreakout}
                onAddBlockType={handleAddNewType}
                editingBlockTypeId={editingBlockTypeId}
                onStartEditBlockType={(id) =>
                  setEditingBlockTypeId((curr) => (curr === id ? null : id))
                }
                onUpdateBlockType={handleSaveBlockType}
                onDeleteBlockType={handleDeleteBlockType}
                showNewTypeForm={showNewTypeForm}
                newTypeColor={newTypeColor}
                onShowNewTypeForm={() => setShowNewTypeForm(true)}
                onHideNewTypeForm={() => {
                  setShowNewTypeForm(false);
                  setNewTypeColor(DEFAULT_TYPE_COLOR);
                }}
              />

              <PersonsPanel
                persons={persons}
                teams={teams}
                onAddTeam={onAddTeam && handleAddTeam}
                onUpdateTeam={onUpdateTeam && handleUpdateTeam}
                onDeleteTeam={onDeleteTeam}
                isOpen={expandedSections.persons}
                onToggle={() => handleSectionClick('persons')}
                onAddPerson={handleAddNewPerson}
                editingPersonId={editingPersonId}
                onStartEditPerson={(id) =>
                  setEditingPersonId((curr) => (curr === id ? null : id))
                }
                onUpdatePerson={handleSavePerson}
                teamChangeWarning={personTeamWarning}
                onChangePersonAccount={onUpdatePerson}
                onDeletePerson={handleDeletePerson}
                showNewPersonForm={showNewPersonForm}
                newPersonColor={newPersonColor}
                onShowNewPersonForm={() => setShowNewPersonForm(true)}
                onHideNewPersonForm={() => {
                  setShowNewPersonForm(false);
                  setNewPersonColor(DEFAULT_PERSON_COLOR);
                }}
                // Docked sidebar only: below lg it is a drawer over the plan.
                dragEnabled={isLg}
              />

              {onAddField && onUpdateField && onMoveField && onDeleteField && (
                <FieldsPanel
                  fields={fields}
                  builtinFields={builtinFields}
                  hiddenMaterialCount={hiddenMaterialCount}
                  onUpdateBuiltinField={onUpdateBuiltinField}
                  isOpen={expandedSections.fields}
                  onToggle={() => handleSectionClick('fields')}
                  onAddField={onAddField}
                  onUpdateField={onUpdateField}
                  onMoveField={onMoveField}
                  onDeleteField={onDeleteField}
                  canUploadFiles={canUploadFiles}
                  maxFields={maxFields}
                  visibility={canChangeFieldVisibility ? { persons, teams } : undefined}
                />
              )}

              <LibraryPanel
                library={library}
                isLoading={isLoadingBlocks}
                isOpen={expandedSections.library}
                onToggle={() => handleSectionClick('library')}
                onAddFromLibrary={onAddFromLibrary}
                onDeleteLibraryItem={handleDeleteLibraryItem}
              />

              <TemplatesPanel
                templates={templates}
                isLoading={isLoadingTemplates}
                isOpen={expandedSections.templates}
                onToggle={() => handleSectionClick('templates')}
                onLoadTemplate={(template) => setPendingTemplate(template)}
                onDeleteTemplate={handleDeleteTemplate}
                onSaveAsTemplate={onSaveAsTemplate}
              />
            </>
          )}
        </div>

        <div
          ref={settingsRef}
          className={cn(
            'flex-shrink-0 relative pb-[env(safe-area-inset-bottom)]',
            !collapsed ? 'border-t bg-muted/40' : 'border-t',
          )}
        >
          {expandedSections.settings && !collapsed && (
            <SettingsPanel
              wideView={wideView}
              onSetWideView={onSetWideView}
              showFullPreviewText={showFullPreviewText}
              onSetShowFullPreviewText={onSetShowFullPreviewText}
              playModeSounds={playModeSounds}
              onSetPlayModeSounds={onSetPlayModeSounds}
              timeVisualizationStrip={timeVisualizationStrip}
              onSetTimeVisualizationStrip={onSetTimeVisualizationStrip}
              onExport={onExport}
              onExportCsv={onExportCsv}
              onImport={onImport}
              onOpenKeyboardShortcuts={onOpenKeyboardShortcuts}
              onOpenAiConnect={aiSession && mcpEnabled ? () => setShowAiConnect(true) : undefined}
              onOpenHistory={onOpenHistory ? () => {
                closeSection('settings');
                onOpenHistory();
              } : undefined}
            />
          )}
          <SidebarBottomBar
            isCollapsed={collapsed}
            isSettingsOpen={expandedSections.settings}
            onToggleSettings={() => handleSectionClick('settings')}
          />
        </div>
      </aside>

      <SidebarDialogs
        pendingTemplate={pendingTemplate}
        onClearPendingTemplate={() => setPendingTemplate(null)}
        onConfirmLoadTemplate={handleConfirmLoadTemplate}
      />
      {AiConnectDialog && aiSession && (
        <AiConnectDialog open={showAiConnect} onOpenChange={setShowAiConnect} session={aiSession} />
      )}
    </>
  );
};
