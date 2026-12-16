import { useId, useRef, useEffect, useState, type KeyboardEvent } from 'react';
import { changeBlockTypeUpdate, getBlockTypeName } from '@/lib/workshopUtils';
import { WorkshopItem, BlockType, Person, MAX_FIELDS, type FieldValue, type FieldWidth } from '@/types/workshop';
import { cn } from '@/lib/utils';
import { useBlockFormState } from '@/hooks/useBlockFormState';
import { useIsMobile } from '@/hooks/use-mobile';
import { useTranslation } from 'react-i18next';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from '@/components/primitives/dialog';
import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerFooter,
} from '@/components/primitives/drawer';
import { Button } from '@/components/primitives/button';
import { Input } from '@/components/primitives/input';
import { NumberInput } from '@/components/atoms/NumberInput';
import { NumberStepper } from '@/components/atoms/NumberStepper';
import { Label } from '@/components/primitives/label';
import { Switch } from '@/components/primitives/switch';
import { FormattedTextField } from '@/components/atoms/FormattedTextField';
import { Check, Lock, Unlock, Trash2, Plus, Users } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/primitives/select';
import { PersonAvatar } from '@/components/atoms/PersonAvatar';
import { UserAvatar } from '@/components/atoms/UserAvatar';
import { DEFAULT_LANES, MIN_LANES, MAX_LANES, DEFAULT_PERSON_COLOR } from '@/lib/workshopDefaults';
import { InlineEntityForm } from '@/modules/sidebar/InlineEntityForm';
import { ColorPicker } from '@/modules/sidebar/atoms/ColorPicker';
import { containerColorOf, DEFAULT_CONTAINER_COLORS } from '@/lib/theme/containerColor';
import {
  findPersonByUserId,
  getTeamMemberIds,
  groupPersonsByTeam,
  isWholeTeamSelected,
  MIN_TEAM_PILL_SIZE,
  personDisplay,
  personForMember,
  teamColor,
  toggleTeamMembers,
} from '@/lib/people';
import { usePlanTeams } from '@/modules/planner/planTeams';
import { usePlanMembers } from '@/modules/planner/planMembers';
import type { SessionMember } from '@/lib/api/types';
import type { ItemConversionKind, ItemConversionOption } from '@/lib/item-conversions';
import { ItemTypeTitle } from './ItemTypeTitle';
import { usePlanFields } from '@/modules/planner/planFields';
import { getFileValues, withFieldValue } from '@/lib/plan-fields';
import { FieldEditor } from './fields/FieldEditor';
import { FieldForm } from './fields/FieldForm';
import { useFieldUploads } from './fields/useFieldUploads';

/** Accounts offered at once in „Mit Zugriff auf diese Session“; the rest behind „Alle anzeigen“. */
const MEMBER_CHIPS_SHOWN = 12;

/** Column span of a field in the details grid: half and third fields take one of two columns from `sm`. */
const dialogColumnSpan = (width: FieldWidth | undefined) =>
  width === 'half' || width === 'third' ? 'sm:col-span-1' : 'sm:col-span-2';

interface BlockEditDialogProps {
  item: WorkshopItem | null;
  blockTypes: BlockType[];
  persons: Person[];
  onClose: () => void;
  onSave: (updates: Partial<WorkshopItem>) => void;
  onAutoSave?: (updates: Partial<WorkshopItem>) => void;
  onDelete?: () => void;
  /** Creates a person in the workshop and returns its id; enables the "+" button. */
  onAddPerson?: (person: Omit<Person, 'id'>) => string;
  /** Conversions of the item, offered by the type in the title; dissolving is left to the item menu. */
  conversions?: ItemConversionOption[];
  /** Converts the item, applying the not yet saved changes of the form first. */
  onConvert?: (kind: ItemConversionKind, pendingUpdates?: Partial<WorkshopItem>) => void;
  onUnsavedChangesChange?: (hasChanges: boolean) => void;
}

export const BlockEditDialog = ({
  item,
  blockTypes,
  persons,
  onClose,
  onSave,
  onAutoSave,
  onDelete,
  onAddPerson,
  conversions = [],
  onConvert,
  onUnsavedChangesChange,
}: BlockEditDialogProps) => {
  const isMobile = useIsMobile();
  const { formData, setFormData, handleSave, handleTextareaBlur, hasUnsavedChanges } =
    useBlockFormState(item, onSave);
  const { t } = useTranslation('common');
  const { t: tFields } = useTranslation('fields');
  const teams = usePlanTeams();
  const planMembers = usePlanMembers();
  const { fields, builtins, addField, maxUploadBytes, maxFields = MAX_FIELDS } = usePlanFields();

  useEffect(() => {
    onUnsavedChangesChange?.(hasUnsavedChanges);
  }, [hasUnsavedChanges, onUnsavedChangesChange]);
  useEffect(() => () => onUnsavedChangesChange?.(false), [onUnsavedChangesChange]);

  const [showNewPersonForm, setShowNewPersonForm] = useState(false);
  useEffect(() => setShowNewPersonForm(false), [item?.id]);
  const [showAddFieldForm, setShowAddFieldForm] = useState(false);
  useEffect(() => setShowAddFieldForm(false), [item?.id]);
  const [showAllMembers, setShowAllMembers] = useState(false);
  useEffect(() => setShowAllMembers(false), [item?.id]);
  const membersId = useId();

  const fixedStartTimeRef = useRef<HTMLInputElement>(null);
  const durationRef = useRef<HTMLInputElement>(null);

  // Enter in a single-line field leaves it with its value kept. In the dialog
  // it also saves; the drawer saves on every change, so there it only closes
  // the keyboard. Saving waits a frame for what the field applies on blur.
  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;
  const handleFieldEnter = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing || !(e.target instanceof HTMLInputElement)) return;
    e.preventDefault();
    e.target.blur();
    if (!isMobile) requestAnimationFrame(() => handleSaveRef.current());
  };

  const getDialogTitle = () => {
    if (!item) return t('dialog.edit');
    return (
      <ItemTypeTitle
        type={item.type}
        conversions={onConvert ? conversions : []}
        onConvert={(kind) => onConvert?.(kind, hasUnsavedChanges ? formData : undefined)}
      />
    );
  };

  // Auto-save helper for mobile drawer: save without closing
  const autoSave = (updates: Partial<WorkshopItem>) => {
    if (isMobile && onAutoSave) {
      onAutoSave(updates);
    }
  };

  // Every caller changes one field per event, so the rendered formData is
  // current. The auto-save must stay outside a setState updater: React may
  // replay updaters while rebasing, and each replay would update the
  // workshop during render, which looped into "Maximum update depth" (#185).
  const handleFieldChange = <K extends keyof WorkshopItem>(field: K, value: WorkshopItem[K]) => {
    const next: Partial<WorkshopItem> = { ...formData, [field]: value };
    setFormData(next);
    autoSave(next);
  };
  // Several fields from one event (a category change that also moves the duration), saved together.
  const handleFieldsChange = (updates: Partial<WorkshopItem>) => {
    const next: Partial<WorkshopItem> = { ...formData, ...updates };
    setFormData(next);
    autoSave(next);
  };

  // Own fields: uploads finish later, so they build on the latest form state.
  const formDataRef = useRef(formData);
  formDataRef.current = formData;
  const draftFieldValue = (fieldId: string, value: FieldValue | undefined) => {
    setFormData((prev) => ({ ...prev, fieldValues: withFieldValue(prev.fieldValues, fieldId, value) }));
  };
  const commitFieldValue = (fieldId: string, value: FieldValue | undefined) => {
    const current = formDataRef.current;
    const next: Partial<WorkshopItem> = { ...current, fieldValues: withFieldValue(current.fieldValues, fieldId, value) };
    formDataRef.current = next;
    setFormData(next);
    autoSave(next);
  };
  const formFiles = (fieldId: string) => {
    const field = fields.find((f) => f.id === fieldId);
    return field ? getFileValues({ fieldValues: formDataRef.current.fieldValues }, field) : [];
  };
  const uploads = useFieldUploads({
    getFiles: formFiles,
    // commitFieldValue moves formDataRef on at once: the next upload builds on this one.
    addFile: (fieldId, file) => commitFieldValue(fieldId, [...formFiles(fieldId), file]),
  });

  // A person created here is assigned to the item right away (in the team chosen in the form).
  const handleAddPerson = (name: string, color: string, teamId?: string | null) => {
    if (!onAddPerson) return;
    const id = onAddPerson({ name, color, ...(teamId && { teamId }) });
    handleFieldChange('personIds', [...(formData.personIds || []), id]);
    setShowNewPersonForm(false);
  };

  // An account with access becomes a Mitwirkende person (once; later picks reuse it) and is assigned.
  const handlePickMember = (member: SessionMember) => {
    if (!onAddPerson) return;
    const id = findPersonByUserId(persons, member.id)?.id ?? onAddPerson(personForMember(member));
    const current = formData.personIds || [];
    if (!current.includes(id)) handleFieldChange('personIds', [...current, id]);
  };

  // Escape closes the open person or field form before it closes the dialog.
  const handleEscapeKeyDown = (e: globalThis.KeyboardEvent) => {
    if (!showNewPersonForm && !showAddFieldForm) return;
    e.preventDefault();
    setShowNewPersonForm(false);
    setShowAddFieldForm(false);
  };

  const renderPersonChip = (person: Person) => {
    const isSelected = (formData.personIds || []).includes(person.id);
    const shown = personDisplay(person, teams, planMembers.byId, t);
    return (
      // Every person of the plan is offered here; only checked ones
      // are assigned, the others stay muted and dashed.
      <Button variant="plain" size="none"
        key={person.id}
        type="button"
        aria-pressed={isSelected}
        onClick={() => {
          const current = formData.personIds || [];
          handleFieldChange('personIds', isSelected
            ? current.filter(id => id !== person.id)
            : [...current, person.id]);
        }}
        className={`flex items-center gap-2 px-3 py-1.5 rounded-lg border-2 transition-colors ${
          isSelected
            ? 'border-primary bg-primary/10'
            : 'border-dashed border-border text-muted-foreground hover:border-primary/50 hover:text-foreground'
        }`}
      >
        <PersonAvatar
          name={person.name}
          color={person.color}
          imageUrl={shown.imageUrl}
          title={shown.title}
          size="xs"
          className={isSelected ? undefined : 'opacity-40'}
        />
        <span className="text-sm">{person.name}</span>
        {isSelected && <Check className="h-3.5 w-3.5 text-primary" aria-hidden="true" />}
      </Button>
    );
  };

  const addPersonButton = onAddPerson && !showNewPersonForm && (
    <Button variant="plain" size="none"
      type="button"
      onClick={() => setShowNewPersonForm(true)}
      className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border-2 border-dashed border-border text-muted-foreground hover:text-foreground hover:border-primary/50 transition-colors"
      title={t('sidebar.addPerson')}
      aria-label={t('sidebar.addPerson')}
    >
      <Plus className="h-4 w-4" />
      {persons.length === 0 && <span className="text-sm">{t('sidebar.addPerson')}</span>}
    </Button>
  );

  // Accounts with access that no person of the plan stands for yet (owner first, then by name).
  const unlinkedMembers = onAddPerson ? planMembers.list.filter((member) => !findPersonByUserId(persons, member.id)) : [];
  const shownMembers = showAllMembers ? unlinkedMembers : unlinkedMembers.slice(0, MEMBER_CHIPS_SHOWN);
  const membersGroup = unlinkedMembers.length > 0 && (
    <div className="space-y-1.5" role="group" aria-labelledby={`${membersId}-label`} aria-describedby={`${membersId}-hint`} data-members-group="">
      <p id={`${membersId}-label`} className="text-xs font-medium text-muted-foreground">{t('dialog.members')}</p>
      <div className="flex flex-wrap gap-2">
        {shownMembers.map((member) => (
          <Button variant="plain" size="none"
            key={member.id}
            type="button"
            data-member-id={member.id}
            onClick={() => handlePickMember(member)}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg border-2 border-dashed border-border text-muted-foreground hover:border-primary/50 hover:text-foreground transition-colors"
          >
            <UserAvatar user={member} size="xs" />
            <span className="text-sm">
              {member.id === planMembers.currentUserId ? t('dialog.memberYou', { name: member.name }) : member.name}
            </span>
            {member.permission === 'view' && <span className="text-xs">{t('dialog.memberViewOnly')}</span>}
          </Button>
        ))}
        {!showAllMembers && unlinkedMembers.length > MEMBER_CHIPS_SHOWN && (
          <Button variant="link" size="none" type="button" onClick={() => setShowAllMembers(true)} className="h-auto px-0 text-xs">
            {t('dialog.membersShowAll', { count: unlinkedMembers.length })}
          </Button>
        )}
      </div>
      <p id={`${membersId}-hint`} className="text-xs text-muted-foreground">{t('dialog.membersHint')}</p>
    </div>
  );

  const formContent = (
    <div className="dialog-fields space-y-4 py-4" onKeyDown={handleFieldEnter}>
      {/* Title */}
      <div className="space-y-2">
        <Label htmlFor="title">{t('dialog.title')}</Label>
        <Input
          id="title"
          value={formData.title || ''}
          onChange={(e) => handleFieldChange('title', e.target.value)}
          placeholder={t('block.titlePlaceholder')}
        />
      </div>

      {/* Own colour - groups and breakouts */}
      {(item?.type === 'group' || item?.type === 'breakout') && (
        <div className="space-y-2">
          <Label>{t('dialog.color')}</Label>
          <ColorPicker
            className="px-0"
            label={t('dialog.color')}
            // Only a valid colour is shown; the default stays "no own colour".
            value={containerColorOf(formData.color)}
            onChange={(color) =>
              handleFieldChange('color', color.toLowerCase() === DEFAULT_CONTAINER_COLORS[item.type].toLowerCase() ? undefined : color)}
            defaultSwatch={{
              color: DEFAULT_CONTAINER_COLORS[item.type],
              label: t('actions.defaultColor'),
              onSelect: () => handleFieldChange('color', undefined),
            }}
          />
        </div>
      )}

      {/* Block Type - nur für Blöcke */}
      {item?.type === 'block' && (
        <div className="space-y-2">
          <Label>{t('dialog.blockType')}</Label>
          <Select
            value={formData.blockTypeId || ''}
            // The duration follows the new category's default while it is still the old one's.
            onValueChange={(value) => handleFieldsChange(changeBlockTypeUpdate(
              { blockTypeId: formData.blockTypeId ?? null, duration: formData.duration ?? 0 },
              value,
              blockTypes,
            ))}
          >
            <SelectTrigger>
              <SelectValue placeholder={t('dialog.selectType')} />
            </SelectTrigger>
            <SelectContent>
              {blockTypes.map(type => (
                <SelectItem key={type.id} value={type.id}>
                  <span className="flex items-center gap-2">
                    <span>{getBlockTypeName(type, t)}</span>
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {/* Breakout-spezifische Felder */}
      {item?.type === 'breakout' && (
        <>
          <div className="space-y-2">
            <Label>{t('dialog.rooms')}</Label>
            <div>
              <NumberStepper
                size="md"
                value={formData.lanes || DEFAULT_LANES}
                onValueChange={(lanes) => handleFieldChange('lanes', lanes)}
                min={MIN_LANES}
                max={MAX_LANES}
                label={t('dialog.rooms')}
                decrementLabel={t('dialog.removeRoom')}
                incrementLabel={t('dialog.addRoom')}
              />
            </div>
          </div>
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="sameInAllBreakouts" className="cursor-pointer">
              {t('dialog.sameInAllRooms')}
            </Label>
            <Switch
              id="sameInAllBreakouts"
              checked={formData.sameInAllBreakouts || false}
              onCheckedChange={(checked) => handleFieldChange('sameInAllBreakouts', checked)}
            />
          </div>
        </>
      )}

      <div className="flex flex-row justify-between items-start gap-4">
        {/* Fixed start time */}
        <div className="basis-1/2 space-y-2">
          <div className="dialog-field-label flex items-center justify-between gap-2">
            <Label htmlFor="fixedStartTime">{t('dialog.fixedStartTime')}</Label>
            <Button variant="plain" size="none"
              type="button"
              onClick={() => {
                if (formData.fixedStartTime) {
                  handleFieldChange('fixedStartTime', undefined);
                } else {
                  fixedStartTimeRef.current?.focus();
                }
              }}
              className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs hover:text-foreground transition-colors"
              title={formData.fixedStartTime ? t('dialog.clearFixedStartTime') : t('dialog.lockStartTime')}
            >
              {formData.fixedStartTime ? (
                <><Lock className="h-3.5 w-3.5 text-primary-text" /><span className="text-primary-text">{t('dialog.fixedStartTimeActive')}</span></>
              ) : (
                <><Unlock className="h-3.5 w-3.5 text-muted-foreground" /><span className="text-muted-foreground">{t('dialog.lockFree')}</span></>
              )}
            </Button>
          </div>
          <Input
            ref={fixedStartTimeRef}
            id="fixedStartTime"
            type="time"
            value={formData.fixedStartTime || ''}
            onChange={(e) => {
              const val = e.target.value;
              handleFieldChange('fixedStartTime', val || undefined);
            }}
          />
        </div>

        {/* Duration */}
        <div className="basis-1/2 space-y-2">
          <div className="dialog-field-label flex items-center justify-between gap-2">
            <Label htmlFor="duration">{t('dialog.duration')}</Label>
            {(item?.type === 'group' || item?.type === 'breakout') && (
              <Button variant="plain" size="none"
                type="button"
                onClick={() => {
                  const next = !formData.durationLocked;
                  handleFieldChange('durationLocked', next);
                  if (next) setTimeout(() => durationRef.current?.focus(), 0);
                }}
                className="flex items-center gap-1.5 rounded-md px-2 py-1 text-xs hover:text-foreground transition-colors"
                title={formData.durationLocked ? t('dialog.unlockDuration') : t('dialog.lockDuration')}
              >
                {formData.durationLocked ? (
                  <><Lock className="h-3.5 w-3.5 text-primary-text" /><span className="text-primary-text">{t('dialog.lockManual')}</span></>
                ) : (
                  <><Unlock className="h-3.5 w-3.5 text-muted-foreground" /><span className="text-muted-foreground">{t('dialog.lockAuto')}</span></>
                )}
              </Button>
            )}
          </div>
          <div
            onClick={() => {
              if ((item?.type === 'group' || item?.type === 'breakout') && !formData.durationLocked) {
                handleFieldChange('durationLocked', true);
                setTimeout(() => durationRef.current?.focus(), 0);
              }
            }}
            className={(item?.type === 'group' || item?.type === 'breakout') && !formData.durationLocked ? 'cursor-pointer' : ''}
          >
            <NumberInput
              ref={durationRef}
              id="duration"
              value={formData.duration ?? 0}
              onValueChange={(duration) => handleFieldChange('duration', duration)}
              // A locked group/breakout duration left empty follows its contents again.
              onEmpty={(item?.type === 'group' || item?.type === 'breakout') && formData.durationLocked ? () => handleFieldChange('durationLocked', false) : undefined}
              min={0}
              disabled={(item?.type === 'group' || item?.type === 'breakout') && !formData.durationLocked}
              className={(item?.type === 'group' || item?.type === 'breakout') && !formData.durationLocked ? 'opacity-50 pointer-events-none' : ''}
            />
          </div>
          {(item?.type === 'group' || item?.type === 'breakout') && !formData.durationLocked && (
            <p className="text-xs text-muted-foreground">{t('dialog.autoCalculated')}</p>
          )}
        </div>
      </div>

      {/* Notes, material (only when switched on) and the plan's own fields (the same for every item):
          half and third fields side by side from `sm` (thirds as halves: the dialog is narrow), the rest across. */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2" data-dialog-fields="">
        <div className={cn('space-y-2', dialogColumnSpan(builtins.notes.width))}>
          <Label htmlFor="notes">{t('dialog.notes')}</Label>
          <FormattedTextField
            id="notes"
            value={formData.notes || ''}
            onChange={(v) => setFormData(prev => ({ ...prev, notes: v }))}
            onBlur={(v) => {
              handleTextareaBlur('notes', v);
              if (isMobile) autoSave({ ...formData, notes: v });
            }}
            placeholder={t('dialog.notesPlaceholder')}
            multiline
            rows={4}
            toolbarSize="sm"
          />
        </div>

        {/* Material: switched off, it is not offered; the stored value stays in the form and is saved unchanged. */}
        {builtins.material.enabled && (
          <div className={cn('space-y-2', dialogColumnSpan(builtins.material.width))}>
            <Label htmlFor="material">{t('dialog.material')}</Label>
            <FormattedTextField
              id="material"
              value={formData.material || ''}
              onChange={(v) => setFormData(prev => ({ ...prev, material: v }))}
              onBlur={(v) => {
                handleTextareaBlur('material', v);
                if (isMobile) autoSave({ ...formData, material: v });
              }}
              placeholder={t('dialog.materialPlaceholder')}
              multiline
              rows={2}
              toolbarSize="sm"
            />
          </div>
        )}

        {fields.map((field) => (
          <FieldEditor
            key={field.id}
            field={field}
            values={formData.fieldValues}
            onDraft={draftFieldValue}
            onCommit={commitFieldValue}
            uploads={uploads}
            className={dialogColumnSpan(field.width)}
          />
        ))}
      </div>
      {/* The uploads' file picker, then "+ Feld für alle Blöcke" */}
      {uploads.input}
      {addField && (showAddFieldForm ? (
        <FieldForm
          className="max-w-sm"
          label={tFields('dialog.addForAll')}
          canUploadFiles={maxUploadBytes > 0}
          submitLabel={tFields('form.add')}
          onSubmit={(values) => {
            addField(values);
            setShowAddFieldForm(false);
          }}
          onCancel={() => setShowAddFieldForm(false)}
        />
      ) : fields.length < maxFields && (
        <div>
          <Button
            type="button"
            variant="link"
            size="none"
            onClick={() => setShowAddFieldForm(true)}
            className="h-auto gap-1 px-0 text-xs"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            {tFields('dialog.addForAll')}
          </Button>
          <p className="text-xs text-muted-foreground">{tFields('dialog.addForAllHint')}</p>
        </div>
      ))}

      {/* Persons */}
      {(persons.length > 0 || onAddPerson) && (
        <div className="space-y-2">
          <Label>{t('dialog.persons')}</Label>
          {teams.length === 0 ? (
            <div className="flex flex-wrap gap-2">
              {persons.map(renderPersonChip)}
              {addPersonButton}
            </div>
          ) : (
            // With teams: one row per team (then "Ohne Team"), each with a "Ganzes Team" toggle.
            <>
              {groupPersonsByTeam(persons, teams).map((group) => {
                const memberIds = group.team ? getTeamMemberIds(persons, group.team.id) : [];
                const wholeTeam = isWholeTeamSelected(formData.personIds || [], memberIds);
                // A whole team (as on the cards: at least two members) becomes a bubble in the team's colour.
                const bubbleColor = group.team && wholeTeam && memberIds.length >= MIN_TEAM_PILL_SIZE ? teamColor(group.team) : null;
                return (
                  <div
                    key={group.team?.id ?? 'none'}
                    className={cn('space-y-1.5', bubbleColor && 'rounded-xl border-2 p-2')}
                    style={bubbleColor ? { borderColor: bubbleColor, backgroundColor: `color-mix(in srgb, ${bubbleColor} 10%, transparent)` } : undefined}
                    data-team-group={group.team?.id ?? ''}
                    data-whole-team={bubbleColor ? '' : undefined}
                  >
                    <div className="flex items-center gap-2 text-xs text-muted-foreground">
                      <span className="font-medium">{group.team ? group.team.name : t('sidebar.noTeam')}</span>
                      {group.team && (
                        <Button variant="plain" size="none"
                          type="button"
                          aria-pressed={wholeTeam}
                          aria-label={t('dialog.wholeTeamOf', { team: group.team.name })}
                          // One field per event: fits the drawer's auto-save (see handleFieldChange).
                          onClick={() => handleFieldChange('personIds', toggleTeamMembers(formData.personIds || [], memberIds))}
                          className={`flex items-center gap-1 rounded-md px-1.5 py-0.5 border transition-colors ${
                            wholeTeam
                              ? 'border-primary bg-primary/10 text-foreground'
                              : 'border-dashed border-border hover:border-primary/50 hover:text-foreground'
                          }`}
                        >
                          <Users className="h-3 w-3" aria-hidden="true" />
                          {t('dialog.wholeTeam')}
                        </Button>
                      )}
                    </div>
                    <div className="flex flex-wrap gap-2">{group.persons.map(renderPersonChip)}</div>
                  </div>
                );
              })}
              {addPersonButton && <div className="flex flex-wrap gap-2">{addPersonButton}</div>}
            </>
          )}
          {membersGroup}
          {onAddPerson && showNewPersonForm && (
            // Keeps Enter in the name field from saving the whole dialog.
            <div className="max-w-xs -mx-1" onKeyDown={(e) => e.stopPropagation()}>
              <InlineEntityForm
                initialName=""
                initialColor={DEFAULT_PERSON_COLOR}
                namePlaceholder={t('sidebar.addPerson')}
                label={t('sidebar.addPerson')}
                onSave={handleAddPerson}
                onCancel={() => setShowNewPersonForm(false)}
                teamSelect={{ teams, initialTeamId: null }}
              />
            </div>
          )}
        </div>
      )}      
    </div>
  );

  const deleteButton = onDelete && (
    <Button
      variant="ghost"
      onClick={() => { onDelete(); onClose(); }}
      className="text-destructive-text hover:text-destructive-text hover:bg-destructive/10"
    >
      <Trash2 className="h-4 w-4 mr-2" />
      {t('dialog.delete')}
    </Button>
  );

  if (isMobile) {
    return (
      <Drawer open={!!item} onOpenChange={(open) => { if (!open) onClose(); }}>
        {/* The form explains itself; there is no separate description. */}
        <DrawerContent className="max-h-[92dvh]" onEscapeKeyDown={handleEscapeKeyDown} aria-describedby={undefined}>
          <DrawerHeader className="text-left">
            <DrawerTitle>{getDialogTitle()}</DrawerTitle>
          </DrawerHeader>
          <div className="overflow-y-auto px-4">
            {formContent}
          </div>
          <DrawerFooter className="flex-row justify-between pt-2">
            {deleteButton}
            <Button className="ml-auto" onClick={onClose}>
              {t('dialog.done')}
            </Button>
          </DrawerFooter>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog open={!!item} onOpenChange={() => onClose()}>
      <DialogContent
        className="max-w-lg flex flex-col overflow-hidden"
        onEscapeKeyDown={handleEscapeKeyDown}
        // The form explains itself; there is no separate description.
        aria-describedby={undefined}
        // A toast (e.g. "Undo" after a conversion) stays usable while the dialog is open.
        onInteractOutside={(e) => {
          if (e.target instanceof Element && e.target.closest('[data-sonner-toaster]')) e.preventDefault();
        }}
      >
        <DialogHeader>
          <DialogTitle>{getDialogTitle()}</DialogTitle>
        </DialogHeader>

        <div className="min-h-0 overflow-y-auto -mx-1 px-1">{formContent}</div>

        <div className="flex shrink-0 justify-between gap-2">
          {deleteButton}
          <div className="flex gap-2 ml-auto">
            <Button variant="outline" onClick={onClose}>
              {t('dialog.cancel')}
            </Button>
            <Button onClick={handleSave}>
              {t('dialog.save')}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
