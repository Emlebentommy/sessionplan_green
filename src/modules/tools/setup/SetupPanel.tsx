/**
 * SetupPanel — „Session einrichten“ (SIDEBAR_SPEC §3.6): what applies to
 * everyone who opens the session. Kategorien (rows → „Kategorie bearbeiten“,
 * „+ Kategorie hinzufügen“), Felder auf den Karten (Notizen, own fields with
 * lock and badge „Typ · Breite“, reorder through the row's „…“, „+ Feld
 * hinzufügen“ or the limit text) and Ansicht („Breite Ansicht“). Fields
 * hidden from this person are not listed but count towards the limit.
 */
import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { CategoryStripe } from '@/components/atoms/CategoryStripe';
import { Switch } from '@/components/primitives/switch';
import { fieldWidthChoice, type BuiltinFieldUpdates, type NewPlanField, type PlanFieldUpdates } from '@/lib/plan-fields';
import { getBlockTypeName, isValidDefaultDuration } from '@/lib/workshopUtils';
import { MAX_FIELDS, type BlockType, type BlockTypeUpdates, type FieldWidth, type Person, type PlanField, type Team } from '@/types/workshop';
import { BUILTIN_FIELD_ICONS, FIELD_TYPE_ICONS } from '@/modules/timeline/fields/fieldIcons';
import { FieldLockBadge } from '@/modules/timeline/fields/FieldLockBadge';
import { useToolsPanelEnv } from '../panelEnv';
import { PanelBody, PanelHeader, PanelSectionHeading, ToolItem, ToolList } from '../PanelParts';
import { RowMenu } from '../RowMenu';
import { neighbourRowFocus, ownRowFocus } from '../rowFocus';
import { rowSelector, type PanelViewState } from '../usePanelViews';
import { CategoryView } from './CategoryView';
import { FieldView, NotesView } from './FieldView';

export interface SetupPanelProps {
  blockTypes: BlockType[];
  /** Blocks of the plan (all days) of a category. */
  categoryUsage: (blockTypeId: string) => number;
  fields: PlanField[];
  notesWidth?: FieldWidth;
  view: PanelViewState | null;
  openView: (state: PanelViewState) => void;
  closeView: (focus?: readonly (string | null | undefined)[]) => void;
  onAddBlockType: (blockType: Omit<BlockType, 'id'>) => string;
  onUpdateBlockType: (id: string, updates: BlockTypeUpdates) => void;
  onDeleteBlockType: (id: string) => void;
  onAddField: (field: NewPlanField) => string | null;
  onUpdateField: (id: string, updates: PlanFieldUpdates) => void;
  onMoveField: (id: string, toIndex: number) => void;
  onDeleteField: (id: string) => void;
  onUpdateNotes: (updates: BuiltinFieldUpdates) => void;
  canUploadFiles: boolean;
  /** Most own fields this person may have (fields restricted to others count too). */
  maxFields: number;
  /** The owner: „Sichtbar für“ with these persons and teams. */
  visibility?: { persons: Person[]; teams: Team[] };
  /** Who reads a restricted field (the lock's text). */
  fieldAudience?: (field: PlanField) => string | null;
  wideView: boolean;
  onSetWideView: (wide: boolean) => void;
}

const ADD_CATEGORY = '[data-setup-add-category]';
const ADD_FIELD = '[data-setup-add-field], [data-setup-field-limit]';

export const SetupPanel = (props: SetupPanelProps) => {
  const { view, blockTypes, fields, closeView } = props;
  const { t } = useTranslation('common');
  const env = useToolsPanelEnv();

  // An open view whose category or field went (deleted, a change from elsewhere, a restore): back to the list.
  const entity = view?.entityId
    ? view.view === 'category-edit'
      ? blockTypes.find((type) => type.id === view.entityId) ?? null
      : fields.find((field) => field.id === view.entityId) ?? null
    : null;
  const lastNameRef = useRef('');
  if (entity) lastNameRef.current = 'name' in entity ? entity.name : '';
  const gone = !!view?.entityId && !entity;
  useEffect(() => {
    if (!gone) return;
    env.announce(t('tools.gone', { name: lastNameRef.current }));
    closeView([ADD_CATEGORY]);
  }, [gone, closeView, env, t]);

  if (view && !gone) {
    if (view.view === 'category-new' || view.view === 'category-edit') {
      const category = view.view === 'category-edit' ? blockTypes.find((type) => type.id === view.entityId) ?? null : null;
      return (
        <CategoryView
          key={view.entityId ?? 'new'}
          category={category}
          usage={category ? props.categoryUsage(category.id) : 0}
          onCancel={() => closeView()}
          onSave={(values) => {
            if (category) {
              props.onUpdateBlockType(category.id, values);
              closeView();
            } else {
              const id = props.onAddBlockType({
                name: values.name,
                color: values.color,
                ...(values.defaultDuration !== null && { defaultDuration: values.defaultDuration }),
              });
              closeView([rowSelector('data-category-id', id)]);
            }
          }}
          onDelete={category ? () => {
            props.onDeleteBlockType(category.id);
            closeView([ADD_CATEGORY]);
          } : undefined}
        />
      );
    }
    if (view.view === 'field-new' || view.view === 'field-edit') {
      const field = view.view === 'field-edit' ? fields.find((candidate) => candidate.id === view.entityId) ?? null : null;
      return (
        <FieldView
          key={view.entityId ?? 'new'}
          field={field}
          canUploadFiles={props.canUploadFiles}
          visibility={props.visibility}
          fieldAudience={props.fieldAudience}
          onCancel={() => closeView()}
          onSave={({ width, ...values }) => {
            if (field) {
              // No width = automatic: an earlier width goes.
              props.onUpdateField(field.id, { ...values, width: width ?? 'auto' });
              closeView();
            } else {
              const id = props.onAddField({ ...values, ...(width && { width }) });
              closeView(id ? [rowSelector('data-field-id', id)] : [ADD_FIELD]);
            }
          }}
          onDelete={field ? () => {
            props.onDeleteField(field.id);
            closeView([ADD_FIELD]);
          } : undefined}
        />
      );
    }
    if (view.view === 'notes') {
      return (
        <NotesView
          width={props.notesWidth}
          onCancel={() => closeView()}
          onSave={(width) => {
            props.onUpdateNotes({ width });
            closeView();
          }}
        />
      );
    }
  }
  return <SetupList {...props} />;
};

const SetupList = ({
  blockTypes,
  fields,
  notesWidth,
  openView,
  onDeleteBlockType,
  onMoveField,
  onDeleteField,
  maxFields,
  wideView,
  onSetWideView,
}: SetupPanelProps) => {
  const { t } = useTranslation(['common', 'fields']);
  const env = useToolsPanelEnv();
  const titleId = useId();
  const categoriesId = useId();
  const fieldsId = useId();
  const viewId = useId();
  const wideId = useId();
  const atLimit = fields.length >= Math.min(maxFields, MAX_FIELDS);

  const widthLabel = (width: unknown) => t(`tools.setup.width.${fieldWidthChoice(width)}`);
  const NotesIcon = BUILTIN_FIELD_ICONS.notes;

  return (
    <>
      <PanelHeader
        tool="setup"
        title={t('tools.setup.name')}
        titleId={titleId}
        subline={t('tools.setup.subline')}
        closeLabel={t('tools.setup.close')}
        onClose={env.close}
        closeVariant={env.placement === 'dialog' ? 'done' : 'x'}
        doneLabel={t('tools.setup.done')}
      />
      <PanelBody>
        <div className="pb-4">
          <section aria-labelledby={categoriesId}>
            <PanelSectionHeading id={categoriesId} section="categories">{t('tools.setup.categories')}</PanelSectionHeading>
            {blockTypes.length > 0 && (
              <ToolList labelledBy={categoriesId}>
                {blockTypes.map((type) => {
                  const name = getBlockTypeName(type, t);
                  const minutes = isValidDefaultDuration(type.defaultDuration) ? type.defaultDuration : null;
                  const open = () => openView({ view: 'category-edit', entityId: type.id, origin: rowSelector('data-category-id', type.id) });
                  return (
                    <ToolItem key={type.id} attributes={{ 'data-category-id': type.id }}>
                      <button
                        type="button"
                        data-tool-row=""
                        onClick={open}
                        title={name}
                        className="tools-row ui-focus relative flex min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md pl-3 text-left"
                      >
                        <CategoryStripe color={type.color} />
                        <span className="min-w-0 flex-1 truncate" data-row-name="">{name}</span>
                        {minutes !== null && (
                          <span className="shrink-0 text-xs tabular-nums text-muted-foreground" data-default-duration={minutes}>
                            {t('units.minutes', { count: minutes })}
                          </span>
                        )}
                      </button>
                      <RowMenu
                        label={t('tools.rowActions', { name })}
                        items={[
                          { key: 'edit', label: t('tools.edit'), icon: <Pencil className="h-3.5 w-3.5" />, onSelect: open },
                          {
                            key: 'delete',
                            label: t('tools.setup.deleteCategory', { name }),
                            icon: <Trash2 className="h-3.5 w-3.5" />,
                            destructive: true,
                            separatorBefore: true,
                            onSelect: () => onDeleteBlockType(type.id),
                            focusAfter: neighbourRowFocus(ADD_CATEGORY),
                          },
                        ]}
                      />
                    </ToolItem>
                  );
                })}
              </ToolList>
            )}
            <div className="px-1.5">
              <button
                type="button"
                onClick={() => openView({ view: 'category-new', origin: ADD_CATEGORY })}
                className="tools-row ui-focus flex w-full items-center gap-2 rounded-md pl-2.5 text-left text-muted-foreground hover:text-foreground"
                data-setup-add-category=""
              >
                <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                {t('tools.setup.addCategory')}
              </button>
            </div>
          </section>

          <section aria-labelledby={fieldsId}>
            <PanelSectionHeading id={fieldsId} section="fields">{t('tools.setup.fields')}</PanelSectionHeading>
            <ToolList labelledBy={fieldsId}>
              <ToolItem attributes={{ 'data-builtin-row': 'notes' }}>
                <button
                  type="button"
                  data-tool-row=""
                  onClick={() => openView({ view: 'notes', origin: '[data-builtin-row="notes"] [data-tool-row]' })}
                  className="tools-row ui-focus flex min-w-0 flex-1 items-center gap-2 rounded-md pl-2.5 text-left"
                >
                  <NotesIcon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1 truncate" data-row-name="">{t('dialog.notes')}</span>
                  <span className="tools-badge shrink-0" data-field-badge="">
                    {t('tools.setup.badge', { type: t('fields:types.longtext'), width: widthLabel(notesWidth) })}
                  </span>
                </button>
                {/* No „…“ for the built-in notes: the badge lines up with those of the other fields. */}
                <span aria-hidden="true" className="tools-row-menu-spacer" />
              </ToolItem>
              {fields.map((field, index) => {
                const Icon = FIELD_TYPE_ICONS[field.type];
                const open = () => openView({ view: 'field-edit', entityId: field.id, origin: rowSelector('data-field-id', field.id) });
                const ownRow = ownRowFocus(rowSelector('data-field-id', field.id));
                return (
                  <ToolItem key={field.id} attributes={{ 'data-field-id': field.id }}>
                    <button
                      type="button"
                      data-tool-row=""
                      onClick={open}
                      title={field.name}
                      className="tools-row ui-focus flex min-w-0 flex-1 items-center gap-2 rounded-md pl-2.5 text-left"
                    >
                      <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="min-w-0 flex-1 truncate" data-row-name="">{field.name}</span>
                      <FieldLockBadge field={field} className="shrink-0" />
                      <span className="tools-badge shrink-0" data-field-badge="">
                        {t('tools.setup.badge', { type: t(`fields:types.${field.type}`), width: widthLabel(field.width) })}
                      </span>
                    </button>
                    <RowMenu
                      label={t('tools.rowActions', { name: field.name })}
                      items={[
                        { key: 'edit', label: t('tools.edit'), icon: <Pencil className="h-3.5 w-3.5" />, onSelect: open },
                        {
                          key: 'up',
                          label: t('fields:panel.moveUp', { name: field.name }),
                          icon: <ArrowUp className="h-3.5 w-3.5" />,
                          disabled: index === 0,
                          onSelect: () => onMoveField(field.id, index - 1),
                          focusAfter: ownRow,
                        },
                        {
                          key: 'down',
                          label: t('fields:panel.moveDown', { name: field.name }),
                          icon: <ArrowDown className="h-3.5 w-3.5" />,
                          disabled: index === fields.length - 1,
                          onSelect: () => onMoveField(field.id, index + 1),
                          focusAfter: ownRow,
                        },
                        // No confirmation: Undo brings the field back with its values.
                        {
                          key: 'delete',
                          label: t('fields:panel.delete', { name: field.name }),
                          icon: <Trash2 className="h-3.5 w-3.5" />,
                          destructive: true,
                          separatorBefore: true,
                          onSelect: () => onDeleteField(field.id),
                          focusAfter: neighbourRowFocus(ADD_FIELD),
                        },
                      ]}
                    />
                  </ToolItem>
                );
              })}
            </ToolList>
            <div className="px-1.5">
              {atLimit ? (
                <p className="px-2.5 py-1.5 text-xs text-muted-foreground" tabIndex={-1} data-setup-field-limit="">
                  {t('fields:panel.limit', { count: MAX_FIELDS })}
                  {maxFields < MAX_FIELDS && ` ${t('fields:visibility.limitHidden', { count: MAX_FIELDS - maxFields })}`}
                </p>
              ) : (
                <button
                  type="button"
                  onClick={() => openView({ view: 'field-new', origin: ADD_FIELD })}
                  className="tools-row ui-focus flex w-full items-center gap-2 rounded-md pl-2.5 text-left text-muted-foreground hover:text-foreground"
                  data-setup-add-field=""
                >
                  <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                  {t('tools.setup.addField')}
                </button>
              )}
            </div>
          </section>

          <section aria-labelledby={viewId}>
            <PanelSectionHeading id={viewId} section="view">{t('tools.setup.view')}</PanelSectionHeading>
            <div className="space-y-1 px-3 py-1">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor={wideId} className="cursor-pointer text-sm">{t('settings.wideView')}</label>
                <Switch id={wideId} aria-describedby={`${wideId}-hint`} checked={wideView} onCheckedChange={(checked) => onSetWideView(checked)} />
              </div>
              <p id={`${wideId}-hint`} className="text-xs text-muted-foreground">{t('settings.wideViewHint')}</p>
            </div>
          </section>
        </div>
      </PanelBody>
    </>
  );
};
