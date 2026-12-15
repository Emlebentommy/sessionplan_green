import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, Columns3, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { cn } from '@/lib/utils';
import { canChangeFieldType, FIELD_TYPES } from '@/lib/plan-fields';
import { MAX_FIELDS, type FieldType, type PlanField } from '@/types/workshop';
import { BUILTIN_FIELD_ICONS, FIELD_TYPE_ICONS } from '@/modules/timeline/fields/fieldIcons';
import { FieldForm } from '@/modules/timeline/fields/FieldForm';
import { SidebarSectionHeader } from './SidebarSectionHeader';

interface FieldsPanelProps {
  fields: PlanField[];
  isOpen: boolean;
  onToggle: () => void;
  onAddField: (field: Omit<PlanField, 'id'>) => void;
  onUpdateField: (id: string, updates: Partial<Pick<PlanField, 'name' | 'type'>>) => void;
  onMoveField: (id: string, toIndex: number) => void;
  onDeleteField: (id: string) => void;
  /** Uploads are on: file fields can be created. */
  canUploadFiles: boolean;
}

/** Hover/focus action of a sidebar row. */
const RowAction = ({
  label,
  onClick,
  destructive = false,
  disabled = false,
  children,
}: {
  label: string;
  onClick: () => void;
  destructive?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) => (
  <Button
    variant="plain"
    size="none"
    disabled={disabled}
    onClick={(e) => {
      e.stopPropagation();
      onClick();
    }}
    className={cn(
      'sidebar-action rounded p-1 transition-opacity',
      destructive ? 'hover:bg-destructive/10' : 'hover:bg-muted-foreground/10',
    )}
    title={label}
    aria-label={label}
  >
    {children}
  </Button>
);

/**
 * Sidebar section "Felder": the columns every block, group and breakout of
 * the session has. Notes and material are built in; own fields (text, longer
 * text, links, files) are added, renamed, reordered and deleted here.
 * Deleting removes the values on all days without asking; the planner offers
 * Undo. The type of a field stays, except text ↔ longer text.
 */
export const FieldsPanel = ({
  fields,
  isOpen,
  onToggle,
  onAddField,
  onUpdateField,
  onMoveField,
  onDeleteField,
  canUploadFiles,
}: FieldsPanelProps) => {
  const { t } = useTranslation(['fields', 'common']);
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const atLimit = fields.length >= MAX_FIELDS;

  const builtinRow = (key: 'notes' | 'material', name: string) => {
    const Icon = BUILTIN_FIELD_ICONS[key];
    return (
      <li key={key} className="sidebar-item sidebar-item-static text-muted-foreground">
        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="flex-1 truncate">{name}</span>
        <span className="text-xs">{t('panel.builtin')}</span>
      </li>
    );
  };

  return (
    <div className="sidebar-panel">
      <SidebarSectionHeader
        icon={Columns3}
        label={
          <>
            {t('panel.title')}
            {fields.length > 0 && (
              <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{fields.length}</span>
            )}
          </>
        }
        isOpen={isOpen}
        onClick={onToggle}
      />

      {isOpen && (
        <div className="sidebar-section">
          <p className="px-3 pb-1 text-xs text-muted-foreground">{t('panel.hint')}</p>
          <ul aria-label={t('panel.title')}>
            {builtinRow('notes', t('common:dialog.notes'))}
            {builtinRow('material', t('common:dialog.material'))}
            {fields.map((field, index) => {
              const Icon = FIELD_TYPE_ICONS[field.type];
              if (editingId === field.id) {
                return (
                  <li key={field.id}>
                    <FieldForm
                      className="mx-1 my-0.5"
                      label={t('panel.edit', { name: field.name })}
                      initialName={field.name}
                      initialType={field.type}
                      types={FIELD_TYPES.filter((type: FieldType) => canChangeFieldType(field.type, type))}
                      canUploadFiles={canUploadFiles}
                      submitLabel={t('common:dialog.save')}
                      onSubmit={(name, type) => {
                        onUpdateField(field.id, { name, type });
                        setEditingId(null);
                      }}
                      onCancel={() => setEditingId(null)}
                    />
                  </li>
                );
              }
              return (
                <li key={field.id} className="sidebar-item sidebar-item-static group" data-field-id={field.id}>
                  <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="flex-1 truncate">
                    {field.name}
                    <span className="sr-only"> ({t(`types.${field.type}`)})</span>
                  </span>
                  <RowAction label={t('panel.moveUp', { name: field.name })} disabled={index === 0} onClick={() => onMoveField(field.id, index - 1)}>
                    <ArrowUp className="h-3 w-3 text-muted-foreground" />
                  </RowAction>
                  <RowAction
                    label={t('panel.moveDown', { name: field.name })}
                    disabled={index === fields.length - 1}
                    onClick={() => onMoveField(field.id, index + 1)}
                  >
                    <ArrowDown className="h-3 w-3 text-muted-foreground" />
                  </RowAction>
                  <RowAction
                    label={t('panel.edit', { name: field.name })}
                    onClick={() => {
                      setShowAddForm(false);
                      setEditingId(field.id);
                    }}
                  >
                    <Pencil className="h-3 w-3 text-muted-foreground" />
                  </RowAction>
                  {/* No confirmation: Undo brings the field back with its values. */}
                  <RowAction label={t('panel.delete', { name: field.name })} onClick={() => onDeleteField(field.id)} destructive>
                    <Trash2 className="h-3 w-3 text-destructive-text" />
                  </RowAction>
                </li>
              );
            })}
          </ul>

          {showAddForm ? (
            <FieldForm
              className="mx-1 my-0.5"
              label={t('panel.add')}
              canUploadFiles={canUploadFiles}
              submitLabel={t('form.add')}
              onSubmit={(name, type) => {
                onAddField({ name, type });
                setShowAddForm(false);
              }}
              onCancel={() => setShowAddForm(false)}
            />
          ) : atLimit ? (
            <p className="px-3 py-1 text-xs text-muted-foreground">{t('panel.limit', { count: MAX_FIELDS })}</p>
          ) : (
            <Button
              variant="plain"
              size="none"
              onClick={() => {
                setEditingId(null);
                setShowAddForm(true);
              }}
              className="sidebar-item text-muted-foreground hover:text-foreground"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{t('panel.add')}</span>
            </Button>
          )}
        </div>
      )}
    </div>
  );
};
