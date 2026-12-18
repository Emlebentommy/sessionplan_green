import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, Columns3, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import {
  canChangeFieldType,
  FIELD_TYPES,
  isFieldWidth,
  type BuiltinFieldKey,
  type BuiltinFieldUpdates,
  type NewPlanField,
  type PlanFieldUpdates,
} from '@/lib/plan-fields';
import { MAX_FIELDS, type FieldType, type Person, type PlanField, type Team } from '@/types/workshop';
import { DEFAULT_PLAN_BUILTINS, type PlanBuiltinFields } from '@/modules/planner/planFields';
import { BUILTIN_FIELD_ICONS, FIELD_TYPE_ICONS } from '@/modules/timeline/fields/fieldIcons';
import { FieldForm } from '@/modules/timeline/fields/FieldForm';
import { FieldLockBadge } from '@/modules/timeline/fields/FieldLockBadge';
import { SidebarSectionHeader } from './SidebarSectionHeader';
import { SidebarRowActions } from './SidebarRowActions';
import { BuiltinFieldWidthForm } from './BuiltinFieldWidthForm';

interface FieldsPanelProps {
  fields: PlanField[];
  /** The notes: their width. */
  builtinFields?: PlanBuiltinFields;
  /** Sets the width of the notes; without it the notes row has no controls. */
  onUpdateBuiltinField?: (key: BuiltinFieldKey, updates: BuiltinFieldUpdates) => void;
  isOpen: boolean;
  onToggle: () => void;
  onAddField: (field: NewPlanField) => void;
  onUpdateField: (id: string, updates: PlanFieldUpdates) => void;
  onMoveField: (id: string, toIndex: number) => void;
  onDeleteField: (id: string) => void;
  /** Uploads are on: file fields can be created. */
  canUploadFiles: boolean;
  /**
   * Most own fields this person may have (fields restricted to others count
   * too, see the planner); default 20.
   */
  maxFields?: number;
  /**
   * The session's owner: the forms offer "Sichtbar für" with these persons
   * and teams. Without it (everyone else) visibility cannot be changed;
   * restricted fields show their lock either way.
   */
  visibility?: { persons: Person[]; teams: Team[] };
}

/** Editing key of a built-in row (own fields use their ID). */
const builtinEditKey = (key: BuiltinFieldKey) => `builtin:${key}`;

/**
 * Sidebar section "Felder": the columns every block, group and breakout of
 * the session has. Notes are built in and always shown. Own fields (text,
 * links, files) are added, renamed, reordered and deleted here. Every field
 * has a width on the cards. Deleting removes the values on all days without
 * asking; the planner offers Undo. The type of a field stays. Only the session's owner chooses
 * who sees a field ("Sichtbar für", `visibility`); restricted fields show a
 * lock for everyone who sees them. Fields hidden from this person count
 * towards the limit (`maxFields`).
 */
export const FieldsPanel = ({
  fields,
  builtinFields = DEFAULT_PLAN_BUILTINS,
  onUpdateBuiltinField,
  isOpen,
  onToggle,
  onAddField,
  onUpdateField,
  onMoveField,
  onDeleteField,
  canUploadFiles,
  maxFields = MAX_FIELDS,
  visibility,
}: FieldsPanelProps) => {
  const { t } = useTranslation(['fields', 'common']);
  const [showAddForm, setShowAddForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const atLimit = fields.length >= Math.min(maxFields, MAX_FIELDS);

  const startEditing = (id: string) => {
    setShowAddForm(false);
    setEditingId(id);
  };

  /** The pencil of a built-in row: its width (shown on hover like other row actions; always on touch). */
  const widthAction = (key: BuiltinFieldKey, name: string) =>
    onUpdateBuiltinField && (
      <Button
        variant="plain"
        size="none"
        onClick={() => startEditing(builtinEditKey(key))}
        className="sidebar-action shrink-0 rounded p-1 hover:bg-muted-foreground/10 [@media(pointer:coarse)]:p-2.5"
        title={t('panel.editWidth', { name })}
        aria-label={t('panel.editWidth', { name })}
      >
        <Pencil className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
      </Button>
    );

  /** The width form in place of a built-in row while it is edited. */
  const widthForm = (key: BuiltinFieldKey, name: string) =>
    onUpdateBuiltinField && editingId === builtinEditKey(key) ? (
      <li key={key}>
        <BuiltinFieldWidthForm
          className="mx-1 my-0.5"
          label={t('panel.editWidth', { name })}
          name={name}
          initialWidth={builtinFields[key].width}
          onSubmit={(width) => {
            onUpdateBuiltinField(key, { width });
            setEditingId(null);
          }}
          onCancel={() => setEditingId(null)}
        />
      </li>
    ) : null;

  const notesName = t('common:dialog.notes');
  const notesRow = widthForm('notes', notesName) ?? (
    <li key="notes" className="sidebar-item sidebar-item-static text-muted-foreground" data-builtin-row="notes">
      <BUILTIN_FIELD_ICONS.notes className="h-4 w-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate">{notesName}</span>
      <span className="text-xs">{t('panel.builtin')}</span>
      {widthAction('notes', notesName)}
    </li>
  );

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
            {notesRow}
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
                      initialWidth={field.width}
                      types={FIELD_TYPES.filter((type: FieldType) => canChangeFieldType(field.type, type))}
                      canUploadFiles={canUploadFiles}
                      visibility={visibility && { ...visibility, initial: field.visibleTo }}
                      submitLabel={t('common:dialog.save')}
                      onSubmit={({ width, ...values }) => {
                        // No width = automatic: an earlier width goes.
                        onUpdateField(field.id, { ...values, width: width ?? 'auto' });
                        setEditingId(null);
                      }}
                      onCancel={() => setEditingId(null)}
                    />
                  </li>
                );
              }
              return (
                <li key={field.id} className="sidebar-item sidebar-item-static group/row relative" data-field-id={field.id}>
                  <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate" title={field.name}>
                    {field.name}
                    <span className="sr-only">
                      {' '}({t(`types.${field.type}`)}{isFieldWidth(field.width) ? `, ${t(`widths.${field.width}`)}` : ''})
                    </span>
                  </span>
                  <FieldLockBadge field={field} className="shrink-0" />
                  <SidebarRowActions
                    menuLabel={t('common:sidebar.rowActions', { name: field.name })}
                    actions={[
                      {
                        key: 'up',
                        label: t('panel.moveUp', { name: field.name }),
                        icon: <ArrowUp className="h-3 w-3 text-muted-foreground" />,
                        disabled: index === 0,
                        onSelect: () => onMoveField(field.id, index - 1),
                      },
                      {
                        key: 'down',
                        label: t('panel.moveDown', { name: field.name }),
                        icon: <ArrowDown className="h-3 w-3 text-muted-foreground" />,
                        disabled: index === fields.length - 1,
                        onSelect: () => onMoveField(field.id, index + 1),
                      },
                      {
                        key: 'edit',
                        label: t('panel.edit', { name: field.name }),
                        icon: <Pencil className="h-3 w-3 text-muted-foreground" />,
                        onSelect: () => startEditing(field.id),
                      },
                      // No confirmation: Undo brings the field back with its values.
                      {
                        key: 'delete',
                        label: t('panel.delete', { name: field.name }),
                        icon: <Trash2 className="h-3 w-3 text-destructive-text" />,
                        destructive: true,
                        onSelect: () => onDeleteField(field.id),
                      },
                    ]}
                  />
                </li>
              );
            })}
          </ul>

          {showAddForm ? (
            <FieldForm
              className="mx-1 my-0.5"
              label={t('panel.add')}
              canUploadFiles={canUploadFiles}
              visibility={visibility}
              submitLabel={t('form.add')}
              onSubmit={(values) => {
                onAddField(values);
                setShowAddForm(false);
              }}
              onCancel={() => setShowAddForm(false)}
            />
          ) : atLimit ? (
            <p className="px-3 py-1 text-xs text-muted-foreground">
              {t('panel.limit', { count: MAX_FIELDS })}
              {maxFields < MAX_FIELDS && ` ${t('visibility.limitHidden', { count: MAX_FIELDS - maxFields })}`}
            </p>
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
