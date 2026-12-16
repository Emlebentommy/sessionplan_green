/**
 * WorkshopPlanner — Top-level planner container component.
 *
 * Role: Shows one plan from its source (a stored session, the public read
 *       link or a snapshot link) and orchestrates the planning UI: owns the
 *       DndContext (drag handling, reordering, imports from the sidebar),
 *       renders header, timeline, sidebar, share dialog and banners, and wires
 *       useWorkshop + Live Mode together (bar, presenter view, the cards' live
 *       context, follow/auto-scroll, its keys). Without edit permission it renders
 *       a read-only planner: no sidebar, drag and drop, inline editing or
 *       editing shortcuts; Live Mode, day switching, print and export stay.
 * Used by: SessionPage, PublicSessionPage, SnapshotPage — keyed by their source.
 */
import { useState, useCallback, useEffect, useMemo, useRef, lazy, Suspense } from 'react';
import type { CSSProperties } from 'react';
import { useFirstBlockAdded } from '@/hooks/useFirstBlockAdded';
import { useMobileHeaderHidden } from '@/hooks/useMobileHeaderHidden';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { CopyPlus, Loader2, LogIn } from 'lucide-react';
import { toast } from 'sonner';
import { useLocale } from '@/contexts/LocaleContext';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { usePageTitle } from '@/hooks/usePageTitle';
import { useIsLg } from '@/hooks/use-lg';
import { useIsMobile } from '@/hooks/use-mobile';
import {
  DndContext,
  PointerSensor,
  TouchSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  DragOverlay,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useWorkshop } from '@/hooks/useWorkshop';
import { DragDropProvider } from '@/hooks/useDragDropContext';
import { useDragHandlers } from '@/hooks/useDragHandlers';
import { usePlannerDataActions } from '@/hooks/usePlannerDataActions';
import { useCreateSessionFromPlan } from '@/hooks/useCreateSessionFromPlan';
import { useJsonFileDrop } from '@/hooks/useJsonFileDrop';
import { FileDropOverlay } from '@/components/atoms/FileDropOverlay';
import { Button } from '@/components/primitives/button';
import { usePlannerPreferences } from '@/hooks/usePlannerPreferences';
import { usePlannerShortcuts } from '@/hooks/usePlannerShortcuts';
import { useUndoToast } from '@/hooks/useUndoToast';
import { useSessionCloseFlow } from '@/hooks/useSessionCloseFlow';
import { KeyboardShortcutHints } from '@/components/sections/KeyboardShortcutHints';
import { calculateEffectiveDuration } from '@/lib/workshopStorage';
import { parseWorkshopJson } from '@/lib/workshopLocalStorage';
import type { FieldVisibility, Person, PlanField, WorkshopItem } from '@/types/workshop';
import { WorkshopHeader } from '@/modules/planner/WorkshopHeader';
import { Timeline } from '@/modules/timeline/Timeline';
import { Sidebar } from '@/modules/sidebar/Sidebar';
import { DragOverlayContent } from '@/modules/timeline/DragOverlayContent';
import { PageFooter } from '../layout/PageFooter';
import { useLiveDay } from '@/hooks/useLiveDay';
import { useLiveFollow } from '@/hooks/useLiveFollow';
import { PlannerLiveContext, type PlannerLive } from '@/modules/planner/plannerLive';
import { LiveTabTitle } from '@/modules/planner/LiveTabTitle';
import type { LiveShortcutHandlers } from '@/hooks/useKeyboardShortcuts';
import { MINUTE_MS } from '@/lib/liveSchedule';
import { getDay, getDayLabel, getDayParamValue, hasAnyItems } from '@/lib/workshop-days';
import { DayBoxes } from '@/modules/planner/DayBoxes';
import { DayStrip } from '@/modules/planner/DayStrip';
import { DayControls } from '@/modules/planner/DayControls';
import { focusLastBlockTitleInput, scrollToLastBlock } from '@/lib/domUtils';
import { createBlockOfType, createItemFromLibrary, createNewBreakout, createNewGroup, findItemById, getWorkshopTitle, isBlankItem, isBreakoutLaneFilled } from '@/lib/workshopUtils';
import type { ItemConversionKind } from '@/lib/item-conversions';
import { conversionLabelKey } from '@/modules/timeline/conversionDisplay';
import { HeaderActionButtons } from '@/modules/planner/HeaderActionButtons';
import { PlannerLoadingScreen } from '@/modules/planner/PlannerLoadingScreen';
import { SyncStatusBanners } from '@/modules/planner/SyncStatusBanners';
import { ReadOnlyNotice } from '@/modules/planner/ReadOnlyNotice';
import { LinkRevokedBanner } from '@/modules/planner/SessionBanners';
import type { ReadOnlyNoticeContent } from '@/modules/planner/readOnlyNotice';
import { useReadOnlyNotice } from '@/hooks/useReadOnlyNotice';
import { noticeKeyOf } from '@/lib/readOnlyNoticeStore';
import { PlannerReadOnlyContext } from '@/modules/planner/plannerReadOnly';
import { PlanTeamsContext } from '@/modules/planner/planTeams';
import { NO_MEMBERS, PlanMembersContext, planMembersOf } from '@/modules/planner/planMembers';
import { useSessionMembers } from '@/hooks/useSessionMembers';
import { PlanFieldsContext, type PlanFieldsContextValue } from '@/modules/planner/planFields';
import {
  collectAttachmentIds,
  countItemsWithMaterial,
  fieldAudienceNames,
  getBuiltinFieldWidth,
  getPlanFields,
  isMaterialEnabled,
  isRestrictedField,
  itemHasMaterial,
  visibilityViolation,
} from '@/lib/plan-fields';
import { publicAttachmentUrl, sessionAttachmentUrl, uploadAttachment } from '@/lib/api/attachments';
import { getTeams } from '@/lib/people';
import type { WorkshopSource } from '@/lib/workshopServer';
import { encodeWorkshopToUrl } from '@/lib/workshopUrl';
import { savePendingSnapshotImport } from '@/lib/pendingSnapshotImport';
import { loginPath, ROUTES } from '@/lib/routes';
import { isStartPlanState } from '@/lib/start-plan';
import { DynamicLinkErrorPage } from '@/components/sections/DynamicLinkErrorPage';
import { PlannerDialogs } from '@/modules/planner/PlannerDialogs';
import { useElementHeight } from '@/hooks/useElementHeight';
import { computeLiveCurrentMinute } from '@/lib/timeVisualization';
import { handleChunkLoadError } from '@/lib/lazyRoute';
import { createModuleLoader, useLoadedModule } from '@/lib/lazy-module';

// Lazy-loaded so the strip's chunk only ships to desktop users with the
// setting enabled. Combined with the `isLg && timeVisualizationStrip` gate
// below, mobile / opted-out users pay zero cost for the feature.
const TimeVisualizationStrip = lazy(() =>
  import('@/modules/planner/TimeVisualizationStrip')
    .then((m) => ({
      default: m.TimeVisualizationStrip,
    }))
    .catch((error): Promise<never> => {
      // Deploy deletes old hashed chunks — recover with a single guarded reload.
      if (handleChunkLoadError(error)) {
        return new Promise(() => {});
      }
      throw error;
    }),
);

// Surfaces that only some sessions ever show: loaded when they first open.
const keyboardShortcutsDialogLoader = createModuleLoader(() => import('@/components/sections/KeyboardShortcutsDialog'));
const playModeBarLoader = createModuleLoader(() => import('@/modules/planner/PlayModeBar'));
const livePresenterLoader = createModuleLoader(() => import('@/modules/planner/LivePresenterView'));
const shareDialogLoader = createModuleLoader(() => import('@/modules/planner/ShareDialog'));

const POINTER_DRAG_ACTIVATION_DISTANCE_PX = 8;
const TOUCH_DRAG_ACTIVATION_DELAY_MS = 250;
const TOUCH_DRAG_ACTIVATION_TOLERANCE_PX = 5;
/** No fields hidden from this person (stable reference for memoised checks). */
const NO_AUDIENCES: FieldVisibility[] = [];

interface SharingState {
  isPublic: boolean;
  hasAgendaLink?: boolean;
  hasEditLink: boolean;
  shareCount: number;
}

export interface WorkshopPlannerProps {
  /** The plan to show. Read on mount: render the planner with a `key` per source. */
  source: WorkshopSource;
}

export const WorkshopPlanner = ({ source }: WorkshopPlannerProps) => {
  const { t } = useTranslation('common');
  const { dateLocale } = useLocale();
  const navigate = useNavigate();
  const { t: tFields } = useTranslation('fields');
  const auth = useOptionalAuth();
  const isLoggedIn = !!auth?.user;
  // Largest upload the server takes (auth state); 0 = uploads off.
  const attachmentMaxBytes = auth?.limits?.attachmentMaxBytes ?? 0;
  const {
    // `plan` is the full document; `activeDay` is the shown day as a regular
    // single-day plan, so day-agnostic components keep working unchanged.
    workshop: plan,
    dayWorkshop: activeDay,
    days,
    activeDayId,
    selectDay,
    addDay,
    duplicateDay,
    removeDay,
    moveDay,
    updateDay,
    updateMetadata,
    addItem,
    insertItemAfter,
    updateItem,
    deleteItem,
    removeBreakoutRoom,
    reorderItems,
    moveItem,
    convertItem,
    addBlockType,
    updateBlockType,
    deleteBlockType,
    addPerson,
    updatePerson,
    deletePerson,
    addTeam,
    updateTeam,
    deleteTeam,
    addField,
    updateField,
    updateBuiltinField,
    moveField,
    deleteField,
    canEdit,
    isLoading,
    loadError,
    retryLoad,
    sessionInfo,
    pollNow,
    incomingUpdate,
    hasUnsyncedChanges,
    syncFailureReason,
    syncFailureDetail,
    fieldLimit,
    restoredEdits,
    acceptIncomingUpdate,
    discardUnsavedChanges,
    reloadServerState,
    setHasPendingFormEdits,
    getHasUnsavedCloseRisk,
    liveChannel,
    undo,
    undoStep,
    redo,
    canUndo,
    canRedo,
    latestUndoKey,
  } = useWorkshop(source);
  const showUndoToast = useUndoToast(latestUndoKey, undoStep);
  const readOnly = !canEdit;
  const sessionId = source.kind === 'session' ? source.id : null;

  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [startTimePopoverOpen, setStartTimePopoverOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<WorkshopItem | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  // Sharing changed in the share dialog since the session was loaded.
  const [sharing, setSharing] = useState<SharingState | null>(null);
  // Bumped when the share dialog closes: a changed permission does not change `sharing`.
  const [shareDialogCloses, setShareDialogCloses] = useState(0);

  const preferences = usePlannerPreferences();
  const {
    showFullPreviewText,
    playModeSounds,
    timeVisualizationStrip,
  } = preferences;
  // A read-only plan has no sidebar: it takes no room either.
  const sidebarCollapsed = readOnly || preferences.sidebarCollapsed;

  const closeFlow = useSessionCloseFlow({
    getHasUnsavedCloseRisk,
    onClose: useCallback(() => navigate(ROUTES.dashboard), [navigate]),
  });

  const isLg = useIsLg();
  const isMobile = useIsMobile();

  const totalDuration = calculateEffectiveDuration(activeDay.items, activeDay.workshop.startTime);
  const planHasItems = hasAnyItems(plan);
  const multiDay = days.length > 1;
  const displayTitle = getWorkshopTitle(plan.workshop.title, t);
  // An error page names its error; it is a child, so its own title would be overwritten.
  usePageTitle(
    isLoading ? null : loadError ? t(`errors.link.${loadError}.title`) : displayTitle || t('planner.titlePlaceholder'),
  );

  // Ref + observed height of the sticky planner chrome. The TimeVisualizationStrip
  // positions itself just below this element so it never collides with the
  // header, PlayModeBar, or incoming-update banners.
  const plannerHeaderRef = useRef<HTMLDivElement | null>(null);
  const plannerHeaderHeight = useElementHeight(plannerHeaderRef);
  const plannerControlsRef = useRef<HTMLDivElement | null>(null);
  const actionBarRef = useRef<HTMLDivElement | null>(null);
  const actionBarHeight = useElementHeight(actionBarRef);
  // On mobile the day tabs sit at the top, a day switch starts reading there too.
  const mobileHeaderHidden = useMobileHeaderHidden(plannerControlsRef, actionBarHeight, activeDayId);

  // The note of a read-only view: below the sticky chrome, collapses after a while or on the
  // first interaction, remembered per link. An alert banner (sync problem) replaces it.
  // Called before the early returns below (rules of hooks).
  const hasSyncBanner = !!incomingUpdate || (syncFailureReason !== null && syncFailureReason !== 'unauthenticated');
  // Once per mount (the planner is keyed per source): a snapshot's key hashes the whole plan.
  const [noticeKey] = useState(() => noticeKeyOf(source));
  const readOnlyNoticeState = useReadOnlyNotice({
    storageKey: !isLoading && !loadError && readOnly && !hasSyncBanner ? noticeKey : null,
    chromeRef: plannerHeaderRef,
  });

  // Adding the first further day replaces the pressed button by the day tabs: the focus goes to the new day.
  const [focusNewDay, setFocusNewDay] = useState(false);
  const addFirstExtraDay = useCallback(() => {
    if (addDay()) setFocusNewDay(true);
  }, [addDay]);
  useEffect(() => {
    if (focusNewDay && multiDay) setFocusNewDay(false);
  }, [focusNewDay, multiDay]);

  // Ref to the timeline content root (the wrapper around <Timeline />). The
  // TimeVisualizationStrip reads block card positions inside this container
  // to compute the viewport indicator.
  const timelineContentRef = useRef<HTMLDivElement | null>(null);

  const { playMode, liveDayId } = useLiveDay(plan, activeDayId, {
    soundsEnabled: playModeSounds,
    source,
    canEdit,
    liveChannel,
  });
  const liveDayLabel = multiDay && playMode.isActive
    ? getDayLabel(days, liveDayId, t)
    : null;
  const dayTabsProps = {
    days,
    activeDayId,
    liveDayId: playMode.isActive ? liveDayId : null,
    dateLocale,
    onSelect: selectDay,
    onAdd: addDay,
    onDuplicate: duplicateDay,
    onRemove: removeDay,
    onMove: moveDay,
    onUpdate: updateDay,
    focusActiveOnMount: focusNewDay,
  };

  // Live Mode's current minute, fed into the strip's "now" marker. null when
  // Live Mode is off or the elapsed value isn't determinable.
  const liveOnShownDay = playMode.isActive && liveDayId === activeDayId;
  const liveCurrentMinute = computeLiveCurrentMinute({
    isActive: liveOnShownDay,
    planPositionMin: playMode.planPositionMin,
  });

  // The cards' view of Live Mode: changes when their content does, not every tick.
  const liveCurrent = liveOnShownDay ? playMode.current : null;
  const liveCurrentId = liveCurrent?.step.id ?? null;
  const liveCurrentEnd = liveCurrent?.endMs ?? 0;
  const liveCurrentHeld = (liveCurrent?.overrunMs ?? 0) > 0;
  const livePaused = !!playMode.schedule?.paused;
  const plannerLive = useMemo<PlannerLive>(() => ({
    active: liveOnShownDay,
    canControl: playMode.canControl,
    items: playMode.itemInfo,
    current: liveCurrentId ? { id: liveCurrentId, endMs: liveCurrentEnd, held: liveCurrentHeld, paused: livePaused } : null,
    skewMs: playMode.skewMs,
    jumpTo: playMode.jumpTo,
  }), [liveOnShownDay, playMode.canControl, playMode.itemInfo, liveCurrentId, liveCurrentEnd, liveCurrentHeld, livePaused, playMode.skewMs, playMode.jumpTo]);

  // Presenter view (`?present=1` opens it, e.g. for a projector), jump menu, follow.
  const { search: locationSearch } = useLocation();
  const [presenterOpen, setPresenterOpen] = useState(() => new URLSearchParams(locationSearch).get('present') === '1');
  const [jumpMenuOpen, setJumpMenuOpen] = useState(false);
  const liveFollow = useLiveFollow({
    active: playMode.isActive,
    defaultFollow: readOnly,
    currentItemId: (playMode.current ?? playMode.upcoming)?.step.id ?? null,
    liveDayId,
    activeDayId,
    selectDay,
  });
  const { isActive: liveActive, canControl: liveCanControl, next: liveNext, previousStep: livePrevious, extend: liveExtend, togglePause: liveTogglePause } = playMode;
  const liveShortcuts = useMemo<LiveShortcutHandlers | null>(() => {
    if (!liveActive) return null;
    const ignore = () => {};
    const control = <T,>(action: T): T | typeof ignore => (liveCanControl ? action : ignore);
    return {
      onNext: control(liveNext),
      onPrevious: control(livePrevious),
      onExtend1: control(() => liveExtend(MINUTE_MS)),
      onShorten1: control(() => liveExtend(-MINUTE_MS)),
      onExtend5: control(() => liveExtend(5 * MINUTE_MS)),
      onTogglePause: control(liveTogglePause),
      onOpenJump: control(() => setJumpMenuOpen(true)),
      onTogglePresenter: () => setPresenterOpen((open) => !open),
    };
  }, [liveActive, liveCanControl, liveNext, livePrevious, liveExtend, liveTogglePause]);

  // Auto-expand sidebar when first block is added, but only if the user hasn't
  // explicitly set a sidebar preference yet (don't persist this expansion).
  useFirstBlockAdded(activeDay.items.length, activeDayId, preferences.expandSidebarByDefault);

  // "New session" from the overview: start with a first block, as if the user
  // had pressed "Add block". Router state, so reload or Back adds no other.
  const location = useLocation();
  const [pendingStartPlan, setPendingStartPlan] = useState(() => isStartPlanState(location.state));
  useEffect(() => {
    if (!isStartPlanState(window.history.state?.usr)) return;
    const { usr: _usr, ...state } = window.history.state ?? {};
    window.history.replaceState(state, '', window.location.href);
  }, []);

  useEffect(() => {
    if (restoredEdits === 'applied') toast.info(t('planner.restoredEdits'));
  }, [restoredEdits, t]);

  // Nothing can be dragged in a read-only plan: its drags never get far enough
  // to start (and it renders no drag handles for the keyboard). The sensors
  // themselves stay, DndContext expects the same ones on every render.
  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: readOnly ? Infinity : POINTER_DRAG_ACTIVATION_DISTANCE_PX },
    }),
    useSensor(TouchSensor, {
      activationConstraint: readOnly
        ? { distance: Infinity }
        : { delay: TOUCH_DRAG_ACTIVATION_DELAY_MS, tolerance: TOUCH_DRAG_ACTIVATION_TOLERANCE_PX },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  // Material is off unless switched on: a library entry with material keeps it, hidden;
  // the toast says so and switches it on in one click. False when there is nothing to say.
  const materialEnabled = isMaterialEnabled(activeDay);
  const handleLibraryItemAdded = useCallback((item: Omit<WorkshopItem, 'id'>): boolean => {
    if (materialEnabled || !itemHasMaterial(item)) return false;
    toast.info(tFields('material.libraryHidden'), {
      duration: 8000,
      // An open details dialog disables pointer events on the page; the action must stay clickable.
      style: { pointerEvents: 'auto' },
      action: { label: tFields('material.show'), onClick: () => updateBuiltinField('material', { enabled: true }) },
    });
    return true;
  }, [materialEnabled, tFields, updateBuiltinField]);

  const {
    activeId,
    activeData,
    activeParentId,
    dropIndicator,
    isDuplicating,
    customCollisionDetection,
    handleDragStart,
    handleDragOver,
    handleDragEnd,
    handleDragCancel,
  } = useDragHandlers({
    workshopItems: activeDay.items,
    addItem,
    updateItem,
    moveItem,
    reorderItems,
    t,
    planFields: activeDay.fields,
    onLibraryItemAdded: handleLibraryItemAdded,
  });

  const dataActions = usePlannerDataActions({ plan });
  // Dropping an exported JSON anywhere on the planner imports it as a new session.
  const { isDraggingJson } = useJsonFileDrop({
    enabled: !isLoading && !loadError && !readOnly,
    onDropFile: dataActions.handleImport,
  });

  const { createSessionFromPlan, isCreating: isSavingCopy } = useCreateSessionFromPlan();
  /** The shown plan becomes a new session of the logged-in person (and is opened). */
  const handleSaveCopy = () => {
    if (source.kind === 'snapshot') {
      // A snapshot link may have been edited by hand: it gets the checks of a file import.
      let checked;
      try {
        checked = parseWorkshopJson(JSON.stringify(plan));
      } catch {
        toast.error(t('planner.importFailed'));
        return;
      }
      void createSessionFromPlan(checked, { successMessage: t('planner.snapshotTakenOver') });
      return;
    }
    void createSessionFromPlan(plan, {
      title: t('planner.copyTitle', { title: displayTitle }),
      successMessage: t('planner.copySaved'),
      // Local edits of a session live on in the copy: closing must not keep them for this one.
      onCreated: discardUnsavedChanges,
      // The files the plan refers to are copied on the server (same IDs in the copy).
      ...(collectAttachmentIds(plan).length > 0 && {
        attachmentsFrom: source.kind === 'session' ? { sessionId: source.id } : { publicToken: source.token },
      }),
    });
  };
  /** Logged out on a public page: log in first, then come back. */
  const handleLoginToCopy = () => {
    if (source.kind === 'snapshot') {
      savePendingSnapshotImport({ encoded: encodeWorkshopToUrl(plan), day: getDayParamValue(plan, activeDayId) });
    }
    navigate(loginPath(source.kind === 'snapshot' ? ROUTES.snapshot : `${location.pathname}${location.search}`));
  };

  const handleAddBlock = useCallback((blockTypeId: string) => {
    const blockType = activeDay.blockTypes.find(bt => bt.id === blockTypeId);
    if (!blockType) return;
    addItem(createBlockOfType(blockType, t));
    setSidebarOpen(false);
  }, [addItem, activeDay.blockTypes, t]);

  const handleAddGroup = () => {
    addItem(createNewGroup(t));
    setSidebarOpen(false);
  };

  const handleAddBreakout = () => {
    addItem(createNewBreakout(t));
    setSidebarOpen(false);
  };

  const handleAddFromLibrary = (item: WorkshopItem) => {
    const added = createItemFromLibrary(item, planFields);
    addItem(added);
    setSidebarOpen(false);
    if (!handleLibraryItemAdded(added)) toast.success(t('dialog.addedFromLibrary'));
  };

  const handleMenuClick = () => {
    if (sidebarCollapsed && isLg) {
      preferences.setSidebarCollapsed(false);
    } else {
      setSidebarOpen(true);
    }
  };

  const handleConvertItem = (id: string, kind: ItemConversionKind) => {
    const item = findItemById(activeDay.items, id);
    const stepKey = item ? convertItem(id, kind) : null;
    if (!item || !stepKey) return;
    // e.g. "dissolve_breakout": dissolving is named after the item type.
    const conversion = conversionLabelKey({ kind, from: item.type });
    showUndoToast(t(`actions.converted.${conversion}`), stepKey);
  };

  // Fields hidden from this person (fields[].visibleTo; never for the owner).
  const hasHiddenFields = sessionInfo?.permission !== 'owner' && (sessionInfo?.hiddenFieldCount ?? 0) > 0;

  /**
   * An item with something in it offers Undo; an empty one is just gone. With fields hidden
   * from this person, an item that looks empty may hold their values: it offers Undo, too.
   */
  const handleDeleteItem = (id: string) => {
    const item = findItemById(activeDay.items, id);
    const stepKey = deleteItem(id);
    if (!item || (isBlankItem(item) && !hasHiddenFields)) return;
    showUndoToast(t(`actions.deleted.${item.type}`), stepKey);
  };

  const handleRemoveBreakoutRoom = (id: string, laneIndex: number) => {
    const breakout = findItemById(activeDay.items, id);
    const stepKey = removeBreakoutRoom(id, laneIndex);
    if (!breakout || !stepKey || !isBreakoutLaneFilled(breakout, laneIndex)) return;
    showUndoToast(t('actions.deleted.room'), stepKey);
  };

  // Categories and persons are deleted without asking: Undo brings them back with their assignments.
  const handleDeleteBlockType = (id: string) => {
    showUndoToast(t('actions.deleted.blockType'), deleteBlockType(id));
  };

  const handleDeletePerson = (id: string) => {
    showUndoToast(t('actions.deleted.person'), deletePerson(id));
  };

  // A team goes the same way; its members stay, without a team (Undo restores both).
  const handleDeleteTeam = (id: string) => {
    showUndoToast(t('actions.deleted.team'), deleteTeam(id));
  };

  // Plan-wide like the persons; the context reaches avatars and pickers deep in the timeline.
  const planTeams = activeDay.teams;
  const teams = useMemo(() => getTeams({ teams: planTeams }), [planTeams]);

  // Accounts with access (pictures of linked persons, the dialog's person picker). Stored
  // sessions only: public and snapshot links never request or show account data.
  const sessionMembers = useSessionMembers(sessionId, {
    enabled: !isLoading && !loadError,
    refreshKey: `${sharing ? `${sharing.isPublic}|${sharing.hasEditLink}|${sharing.shareCount}` : ''}|${shareDialogCloses}`,
  });
  const currentUserId = auth?.user?.id ?? null;
  const planMembers = useMemo(
    () => (sessionId ? planMembersOf(sessionMembers, currentUserId) : NO_MEMBERS),
    [sessionId, sessionMembers, currentUserId],
  );

  // Field visibility (fields[].visibleTo): only the owner restricts fields or changes who reads them.
  const isOwner = sessionInfo?.permission === 'owner';
  const ownerId = sessionInfo?.owner?.id ?? null;
  const hiddenFieldAudiences = sessionInfo?.hiddenFieldAudiences ?? NO_AUDIENCES;

  // A field goes with its values on every day; Undo brings both back. A restricted field deleted by
  // someone else cannot come back: re-adding it would change who sees it, which only the owner may.
  const handleDeleteField = (id: string) => {
    const field = planFields.find((candidate) => candidate.id === id);
    if (sessionId && !isOwner && field && isRestrictedField(field)) {
      deleteField(id);
      toast(tFields('visibility.deletedRestricted', { name: field.name }));
      return;
    }
    showUndoToast(tFields('deleted'), deleteField(id));
  };

  // Own fields, plan-wide as well; cards and the details dialog read them (and file access) from the context.
  const planFieldList = activeDay.fields;
  const planFields = useMemo(() => getPlanFields({ fields: planFieldList }), [planFieldList]);
  // Notes and material (plan-wide): widths, and whether material is shown at all.
  const planBuiltinFields = activeDay.builtinFields;
  const builtins = useMemo<PlanFieldsContextValue['builtins']>(() => ({
    notes: { width: getBuiltinFieldWidth({ builtinFields: planBuiltinFields }, 'notes') },
    material: {
      enabled: isMaterialEnabled({ builtinFields: planBuiltinFields }),
      width: getBuiltinFieldWidth({ builtinFields: planBuiltinFields }, 'material'),
    },
  }), [planBuiltinFields]);
  // Material entered while it is off (all days): the Fields panel says how much is hidden.
  const hiddenMaterialCount = useMemo(() => (builtins.material.enabled ? 0 : countItemsWithMaterial(plan)), [builtins.material.enabled, plan]);
  // The lock of a restricted field names who besides the owner may read it (plan persons and teams).
  const planPersonList = activeDay.persons;
  const fieldAudience = useCallback((field: PlanField): string | null => {
    if (!isRestrictedField(field)) return null;
    const names = fieldAudienceNames(field, planPersonList ?? [], teams).join(', ');
    if (isOwner) return names ? tFields('visibility.badgeOwner', { names }) : tFields('visibility.badgeOwnerOnly');
    return names ? tFields('visibility.badge', { names }) : tFields('visibility.badgeOnlyOwner');
  }, [planPersonList, teams, isOwner, tFields]);
  // Everyone but the owner: moving a person into a team that would let another account read a
  // restricted field is refused by the server, so the person form says so before saving.
  const personTeamWarning = useCallback((person: Person, teamId: string | null): string | null => {
    const persons = planPersonList ?? [];
    const after = persons.map((candidate) => {
      if (candidate.id !== person.id) return candidate;
      const { teamId: _teamId, ...rest } = candidate;
      return teamId ? { ...rest, teamId } : rest;
    });
    // Fields hidden from this person count too: the server refuses the move for them as well.
    const violation = visibilityViolation(
      { fields: planFieldList, persons },
      { fields: planFieldList, persons: after },
      ownerId,
      hiddenFieldAudiences,
    );
    return violation ? tFields('visibility.teamChangeBlocked') : null;
  }, [planPersonList, planFieldList, ownerId, hiddenFieldAudiences, tFields]);
  const planFieldsValue = useMemo<PlanFieldsContextValue>(() => ({
    fields: planFields,
    builtins,
    // Snapshot links carry no files: their chips show the names only.
    attachmentHref: source.kind === 'session'
      ? (ref) => sessionAttachmentUrl(source.id, ref.attachmentId)
      : source.kind === 'public'
        ? (ref) => publicAttachmentUrl(source.token, ref.attachmentId)
        : () => null,
    upload: canEdit && source.kind === 'session' && attachmentMaxBytes > 0
      ? (file, options) => uploadAttachment(source.id, file, options)
      : undefined,
    maxUploadBytes: attachmentMaxBytes,
    addField: canEdit ? addField : undefined,
    maxFields: fieldLimit,
    fieldAudience,
    hasHiddenFields,
  }), [planFields, builtins, source, canEdit, attachmentMaxBytes, addField, fieldLimit, fieldAudience, hasHiddenFields]);

  const handleOpenStartTime = useCallback(() => setStartTimePopoverOpen(true), []);
  const dayIds = useMemo(() => days.map((day) => day.id), [days]);
  const ignoreClose = useCallback(() => {}, []);

  const shortcuts = usePlannerShortcuts({
    blockTypes: activeDay.blockTypes,
    dayIds,
    planHasItems,
    // Off while dragging: Alt then means "drop a copy", not the shortcut hints.
    isAvailable: !editingItem && !isLoading && !loadError && !activeId,
    readOnly,
    isPlayModeActive: playMode.isActive,
    isPlayModeSharedControl: playMode.isShared && playMode.canControl,
    activatePlayMode: playMode.activate,
    deactivatePlayMode: playMode.deactivate,
    liveShortcuts,
    addItem,
    addBlockOfType: handleAddBlock,
    addDay,
    selectDay,
    closeSession: sessionId ? closeFlow.handleClose : ignoreClose,
    openStartTime: handleOpenStartTime,
    undo,
    redo,
  });

  const KeyboardShortcutsDialog = useLoadedModule(keyboardShortcutsDialogLoader, shortcuts.shortcutsHelpOpen)?.KeyboardShortcutsDialog;
  const PlayModeBar = useLoadedModule(playModeBarLoader, playMode.isActive)?.PlayModeBar;
  const LivePresenterView = useLoadedModule(livePresenterLoader, presenterOpen)?.LivePresenterView;
  const ShareDialog = useLoadedModule(shareDialogLoader, shareOpen)?.ShareDialog;

  // Read by the effect below: it must not re-run for each new shortcuts object.
  const addFirstBlockRef = useRef<() => void>(() => {});
  addFirstBlockRef.current = () => {
    shortcuts.addBlock();
    focusLastBlockTitleInput();
    scrollToLastBlock();
  };
  useEffect(() => {
    if (!pendingStartPlan || isLoading || loadError) return;
    setPendingStartPlan(false);
    if (!planHasItems && canEdit) addFirstBlockRef.current();
  }, [pendingStartPlan, isLoading, loadError, planHasItems, canEdit]);

  if (isLoading) return <PlannerLoadingScreen />;
  if (loadError) return <DynamicLinkErrorPage kind={loadError} onRetry={retryLoad} />;

  const currentSharing = sharing ?? sessionInfo;
  const isShared = !!currentSharing
    && (currentSharing.isPublic || !!currentSharing.hasAgendaLink || currentSharing.hasEditLink || currentSharing.shareCount > 0);

  const syncBanner = sessionId ? (
    <SyncStatusBanners
      incomingUpdate={!!incomingUpdate}
      restoredConflict={restoredEdits === 'conflict'}
      hasUnsyncedChanges={hasUnsyncedChanges}
      syncFailureReason={syncFailureReason}
      syncFailureDetail={syncFailureDetail}
      onAcceptIncomingUpdate={acceptIncomingUpdate}
      onSaveCopy={handleSaveCopy}
      isSavingCopy={isSavingCopy}
      onDownload={dataActions.handleExport}
      onUndo={canUndo ? undo : undefined}
      onReloadServerState={() => void reloadServerState()}
    />
  ) : source.kind === 'public' && syncFailureReason === 'deleted' ? (
    // The public link was turned off or replaced while open: say so instead of going stale silently.
    <LinkRevokedBanner />
  ) : null;

  const copyAction = isLoggedIn ? (
    <Button type="button" variant="outline" size="sm" className="gap-2" onClick={handleSaveCopy} disabled={isSavingCopy}>
      {isSavingCopy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <CopyPlus className="h-3.5 w-3.5" aria-hidden />}
      {t(source.kind === 'snapshot' ? 'planner.takeOverSnapshot' : 'planner.saveAsCopy')}
    </Button>
  ) : (
    <Button type="button" variant="outline" size="sm" className="gap-2" onClick={handleLoginToCopy}>
      <LogIn className="h-3.5 w-3.5" aria-hidden />
      {t(source.kind === 'snapshot' ? 'planner.loginToTakeOver' : 'planner.loginToCopy')}
    </Button>
  );
  // One descriptor for the note and the badge's (i), so its text and action outlast the note.
  const readOnlyNotice: ReadOnlyNoticeContent | null = readOnly && !hasSyncBanner ? (
    source.kind === 'snapshot'
      ? { title: t('planner.readOnlyView.snapshotTitle'), hint: t('planner.readOnlyView.snapshotHint'), action: copyAction }
      : source.kind === 'public'
        ? { title: t('planner.readOnlyView.publicTitle'), hint: t('planner.readOnlyView.publicHint'), action: copyAction }
        : {
          title: t('planner.readOnlyView.sharedTitle'),
          hint: t('planner.readOnlyView.sharedHint', { owner: sessionInfo?.owner?.name ?? '' }),
          action: copyAction,
        }
  ) : null;

  return (
    <PlannerReadOnlyContext.Provider value={readOnly}>
    <PlanTeamsContext.Provider value={teams}>
    <PlanMembersContext.Provider value={planMembers}>
    <PlanFieldsContext.Provider value={planFieldsValue}>
    <DndContext
      sensors={sensors}
      collisionDetection={customCollisionDetection}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <DragDropProvider value={{ activeId, activeData, activeParentId, dropIndicator, isDuplicating }}>
        {/* Planner chrome stays at the top. */}
        <div
          ref={plannerHeaderRef}
          data-planner-chrome=""
          style={{ '--planner-header-top': mobileHeaderHidden ? `-${actionBarHeight}px` : '0px' } as CSSProperties}
          className={`sticky top-[var(--planner-header-top)] md:top-0 z-30 print:static print:px-0 print:pt-0 transition-[top,padding-left] duration-200 ease-out motion-reduce:transition-none ${sidebarCollapsed ? '' : 'lg:pl-72'}`}
        >
          <div ref={plannerControlsRef} className="planner-chrome-row flex flex-col items-stretch gap-0 md:flex-row md:items-start md:gap-3 md:px-4 bg-card/95 backdrop-blur-sm supports-[backdrop-filter]:bg-card/80 md:bg-transparent md:backdrop-blur-none md:border-0">
            <WorkshopHeader
              metadata={activeDay.workshop}
              totalDuration={totalDuration}
              onUpdate={updateMetadata}
              isSidebarCollapsed={sidebarCollapsed}
              startTimePopoverOpen={startTimePopoverOpen}
              onStartTimePopoverOpenChange={setStartTimePopoverOpen}
              asHeading
              titleOnly={multiDay && !isMobile}
              dayTabs={multiDay && isMobile ? <DayStrip {...dayTabsProps} /> : null}
              onAddDay={canEdit && planHasItems && !multiDay ? addFirstExtraDay : undefined}
              printDayLabel={multiDay ? getDayLabel(days, activeDayId, t) : undefined}
              onMenuClick={readOnly ? undefined : handleMenuClick}
            />
            {multiDay && !isMobile && (
              <DayBoxes
                {...dayTabsProps}
                activeControls={
                  <DayControls
                    strongIcons
                    metadata={activeDay.workshop}
                    totalDuration={totalDuration}
                    onUpdate={updateMetadata}
                    startTimePopoverOpen={startTimePopoverOpen}
                    onStartTimePopoverOpenChange={setStartTimePopoverOpen}
                  />
                }
              />
            )}
            <HeaderActionButtons
              actionBarRef={actionBarRef}
              isReadOnly={readOnly}
              readOnlyNotice={readOnlyNotice}
              readOnlyPulse={readOnlyNoticeState.justCollapsed}
              playMode={playMode}
              canUndo={canUndo}
              onUndo={undo}
              canRedo={canRedo}
              onRedo={redo}
              onAddDay={canEdit && planHasItems && !multiDay ? addFirstExtraDay : undefined}
              onMenuClick={readOnly ? undefined : handleMenuClick}
              isSidebarCollapsed={sidebarCollapsed}
              onOpenShare={sessionId ? () => setShareOpen(true) : undefined}
              isShared={isShared}
              onExportJson={dataActions.handleExport}
              onExportCsv={dataActions.handleExportCsv}
              onClose={sessionId ? closeFlow.handleClose : undefined}
            />
          </div>
          {playMode.isActive && PlayModeBar && (
            <PlayModeBar
              playMode={playMode}
              dayLabel={liveDayLabel}
              soundsEnabled={playModeSounds}
              onToggleSounds={() => preferences.setPlayModeSounds(!playModeSounds)}
              follow={liveFollow.follow}
              onFollowChange={liveFollow.setFollow}
              onBackToCurrent={liveFollow.backToCurrent}
              onOpenPresenter={() => setPresenterOpen(true)}
              jumpMenuOpen={jumpMenuOpen}
              onJumpMenuOpenChange={setJumpMenuOpen}
            />
          )}
          {playMode.isActive && <LiveTabTitle playMode={playMode} title={displayTitle || t('planner.titlePlaceholder')} />}
          {syncBanner}
        </div>
        {/* Not in the sticky chrome: the note scrolls away with the page and never covers the plan. */}
        {readOnlyNotice && <ReadOnlyNotice notice={readOnlyNoticeState} content={readOnlyNotice} />}
        <div className="flex w-full bg-background min-h-screen">
          {!readOnly && (
            <>
              {/* Spacer: reserves horizontal space for the fixed sidebar on desktop */}
              <div className={`hidden lg:block flex-shrink-0 transition-all duration-200 ease-out ${sidebarCollapsed ? 'w-0' : 'w-72'}`} />
              <Sidebar
                blockTypes={activeDay.blockTypes}
                persons={activeDay.persons || []}
                onAddBlock={handleAddBlock}
                onAddGroup={handleAddGroup}
                onAddBreakout={handleAddBreakout}
                onAddFromLibrary={handleAddFromLibrary}
                onLoadTemplate={dataActions.handleLoadTemplate}
                onAddBlockType={addBlockType}
                onUpdateBlockType={updateBlockType}
                onDeleteBlockType={handleDeleteBlockType}
                onAddPerson={addPerson}
                onUpdatePerson={updatePerson}
                onDeletePerson={handleDeletePerson}
                teams={teams}
                onAddTeam={addTeam}
                onUpdateTeam={updateTeam}
                onDeleteTeam={handleDeleteTeam}
                fields={planFields}
                builtinFields={builtins}
                hiddenMaterialCount={hiddenMaterialCount}
                onUpdateBuiltinField={updateBuiltinField}
                onAddField={addField}
                onUpdateField={updateField}
                onMoveField={moveField}
                onDeleteField={handleDeleteField}
                canUploadFiles={attachmentMaxBytes > 0}
                maxFields={fieldLimit}
                canChangeFieldVisibility={isOwner}
                personTeamWarning={sessionId && !isOwner ? personTeamWarning : undefined}
                showFullPreviewText={showFullPreviewText}
                onSetShowFullPreviewText={preferences.setShowFullPreviewText}
                playModeSounds={playModeSounds}
                onSetPlayModeSounds={preferences.setPlayModeSounds}
                timeVisualizationStrip={timeVisualizationStrip}
                onSetTimeVisualizationStrip={preferences.setTimeVisualizationStrip}
                onExport={dataActions.handleExport}
                onExportCsv={dataActions.handleExportCsv}
                onImport={dataActions.handleImport}
                aiSession={sessionId ? { id: sessionId, title: displayTitle || t('planner.titlePlaceholder') } : null}
                onSaveAsTemplate={planHasItems ? () => dataActions.setSaveTemplateDialogOpen(true) : undefined}
                isOpen={sidebarOpen}
                onClose={() => setSidebarOpen(false)}
                isCollapsed={sidebarCollapsed}
                onToggleCollapse={() => preferences.setSidebarCollapsed(!sidebarCollapsed)}
                onOpenKeyboardShortcuts={shortcuts.showShortcutsHelpFromSettings}
              />
            </>
          )}
          {KeyboardShortcutsDialog && (
            <KeyboardShortcutsDialog open={shortcuts.shortcutsHelpOpen} onOpenChange={shortcuts.setShortcutsHelpOpen} />
          )}
          {shortcuts.altHintsVisible && <KeyboardShortcutHints />}
          {/* Main content */}
          <div className="flex-1 min-w-0">
            <div
              ref={timelineContentRef}
              data-testid="timeline-content"
              className="mx-auto px-4 sm:px-6 md:px-0 overflow-x-clip lg:overflow-x-visible"
            >
              <PlannerLiveContext.Provider value={plannerLive}>
              <Timeline
                key={multiDay ? activeDayId : undefined}
                renderWhenEmpty
                items={activeDay.items}
                blockTypes={activeDay.blockTypes}
                persons={activeDay.persons || []}
                showFullPreviewText={showFullPreviewText}
                startTime={activeDay.workshop.startTime}
                targetDuration={activeDay.workshop.targetDuration}
                durationLocked={activeDay.workshop.durationLocked}
                onUpdateItem={updateItem}
                onAddPerson={addPerson}
                onDeleteItem={handleDeleteItem}
                onRemoveBreakoutRoom={handleRemoveBreakoutRoom}
                onConvertItem={handleConvertItem}
                onAddItem={addItem}
                onInsertItemAfter={insertItemAfter}
                onSaveToLibrary={dataActions.handleSaveToLibrary}
                dropIndicator={dropIndicator}
                blockPlayStates={playMode.blockPlayStates}
                onOpenDialog={pollNow}
                date={activeDay.workshop.date}
                description={activeDay.workshop.description}
                onUpdateDescription={readOnly ? undefined : (desc) => updateMetadata({ description: desc })}
                onAddStartTimeClick={handleOpenStartTime}
                onStartTimePick={(startTime) => updateMetadata({ startTime })}
                editingItem={editingItem}
                onEditingItemChange={setEditingItem}
                onEditFormUnsavedChange={setHasPendingFormEdits}
              />
              </PlannerLiveContext.Provider>

              <PageFooter className="mt-12" />
            </div>
          </div>
        </div>
      </DragDropProvider>

      {/* Drag Overlay */}
      <DragOverlay>
        {activeId && (
          <DragOverlayContent
            activeId={activeId}
            activeData={activeData}
            items={activeDay.items}
            blockTypes={activeDay.blockTypes}
            isDuplicating={isDuplicating}
          />
        )}
      </DragOverlay>

      {LivePresenterView && (
        <LivePresenterView
          open={presenterOpen}
          onOpenChange={setPresenterOpen}
          playMode={playMode}
          items={playMode.isActive ? getDay(plan, liveDayId).items : activeDay.items}
          persons={activeDay.persons || []}
          sessionTitle={displayTitle || t('planner.titlePlaceholder')}
        />
      )}

      <PlannerDialogs
        saveTemplateDialog={dataActions.saveTemplateDialogOpen}
        onSaveTemplateDialogChange={dataActions.setSaveTemplateDialogOpen}
        templateName={dataActions.templateName}
        onTemplateNameChange={dataActions.setTemplateName}
        onSaveTemplate={dataActions.handleSaveAsTemplate}
        showCloseConfirmDialog={closeFlow.showCloseConfirmDialog}
        onShowCloseConfirmDialogChange={closeFlow.handleCloseConfirmOpenChange}
        onConfirmCloseSession={closeFlow.handleConfirmCloseSession}
      />

      {sessionId && sessionInfo && ShareDialog && (
        <ShareDialog
          open={shareOpen}
          onOpenChange={(open) => {
            setShareOpen(open);
            if (!open) setShareDialogCloses((count) => count + 1);
          }}
          sessionId={sessionId}
          title={displayTitle}
          permission={sessionInfo.permission}
          owner={sessionInfo.owner}
          plan={plan}
          activeDayId={activeDayId}
          onExportJson={dataActions.handleExport}
          onExportCsv={dataActions.handleExportCsv}
          onSharingChanged={setSharing}
        />
      )}

      {/* Slim time-distribution visualization anchored to the bottom of the
          sticky planner chrome. Opt-in (settings toggle, default OFF) AND
          desktop only; pure rendering — no DnD, no business logic. The
          setting fully unmounts the component; the lg gate below also keeps
          it from mounting on mobile / tablet. Wrapped in Suspense so the
          lazy chunk can load asynchronously. */}
      {timeVisualizationStrip && isLg && (
        <Suspense fallback={null}>
          <TimeVisualizationStrip
            items={activeDay.items}
            blockTypes={activeDay.blockTypes}
            startTime={activeDay.workshop.startTime}
            topOffsetPx={plannerHeaderHeight}
            timelineContentRef={timelineContentRef}
            liveCurrentMinute={liveCurrentMinute}
          />
        </Suspense>
      )}
    </DndContext>
    {isDraggingJson && <FileDropOverlay label={t('planner.dropJsonToImport')} />}
    </PlanFieldsContext.Provider>
    </PlanMembersContext.Provider>
    </PlanTeamsContext.Provider>
    </PlannerReadOnlyContext.Provider>
  );
};
