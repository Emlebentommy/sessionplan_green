import { Button } from '@/components/primitives/button';
import { Palette, Plus, FolderPlus, SquareSplitHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { BlockType } from '@/types/workshop';
import { getBlockTypeName, isValidDefaultDuration } from '@/lib/workshopUtils';
import { SidebarSectionHeader } from './SidebarSectionHeader';
import { DraggableBlockType } from './DraggableBlockType';
import { DraggableSpecialType } from './DraggableSpecialType';
import { InlineEntityForm } from './InlineEntityForm';

interface BlockTypesPanelProps {
  blockTypes: BlockType[];
  isOpen: boolean;
  onToggle: () => void;
  onAddBlock: (blockTypeId: string) => void;
  onAddGroup: () => void;
  onAddBreakout: () => void;
  /** `defaultDuration`: minutes new blocks of the category start with, or null for none (15). */
  onAddBlockType: (name: string, color: string, defaultDuration: number | null) => void;
  editingBlockTypeId: string | null;
  onStartEditBlockType: (id: string) => void;
  onUpdateBlockType: (id: string, name: string, color: string, defaultDuration: number | null) => void;
  onDeleteBlockType: (id: string) => void;
  showNewTypeForm: boolean;
  newTypeColor: string;
  onShowNewTypeForm: () => void;
  onHideNewTypeForm: () => void;
}

export const BlockTypesPanel = ({
  blockTypes,
  isOpen,
  onToggle,
  onAddBlock,
  onAddGroup,
  onAddBreakout,
  onAddBlockType,
  editingBlockTypeId,
  onStartEditBlockType,
  onUpdateBlockType,
  onDeleteBlockType,
  showNewTypeForm,
  newTypeColor,
  onShowNewTypeForm,
  onHideNewTypeForm,
}: BlockTypesPanelProps) => {
  const { t } = useTranslation('common');

  return (
    <div className="sidebar-panel">
      <SidebarSectionHeader
        icon={Palette}
        label={t('sidebar.blockTypes')}
        isOpen={isOpen}
        onClick={onToggle}
      />

      {isOpen && (
        <div className="sidebar-section">
          {blockTypes.map((type, index) =>
            editingBlockTypeId === type.id ? (
              <InlineEntityForm
                key={type.id}
                initialName={getBlockTypeName(type, t)}
                initialColor={type.color}
                namePlaceholder={t('sidebar.addType')}
                label={t('sidebar.editType')}
                // An unchanged name keeps the stored one, so translations never get persisted.
                onSave={(name, color, _teamId, defaultDuration) =>
                  onUpdateBlockType(type.id, name === getBlockTypeName(type, t) ? type.name : name, color, defaultDuration ?? null)
                }
                onCancel={() => onStartEditBlockType(type.id)}
                onDelete={() => onDeleteBlockType(type.id)}
                durationInput={{ initial: isValidDefaultDuration(type.defaultDuration) ? type.defaultDuration : null }}
              />
            ) : (
              <DraggableBlockType
                key={type.id}
                type={type}
                onModify={() => onStartEditBlockType(type.id)}
                onAdd={() => onAddBlock(type.id)}
                shortcutDigit={index < 9 ? index + 1 : undefined}
              />
            )
          )}

          {showNewTypeForm ? (
            <InlineEntityForm
              initialName=""
              initialColor={newTypeColor}
              namePlaceholder={t('sidebar.addType')}
              label={t('sidebar.addType')}
              onSave={(name, color, _teamId, defaultDuration) => onAddBlockType(name, color, defaultDuration ?? null)}
              onCancel={onHideNewTypeForm}
              durationInput={{ initial: null }}
            />
          ) : (
            <Button variant="plain" size="none"
              onClick={onShowNewTypeForm}
              className="sidebar-item text-muted-foreground hover:text-foreground"
            >
              <Plus className="h-4 w-4" />
              <span>{t('sidebar.addType')}</span>
            </Button>
          )}

          <DraggableSpecialType
            dragType="new-group"
            icon={FolderPlus}
            label={t('sidebar.group')}
            onAdd={onAddGroup}
            shortcutId="addGroup"
          />

          <DraggableSpecialType
            dragType="new-breakout"
            icon={SquareSplitHorizontal}
            label={t('sidebar.breakout')}
            onAdd={onAddBreakout}
            shortcutId="addBreakout"
          />
        </div>
      )}
    </div>
  );
};
