/**
 * WorkshopPlanner — Top-level planner container component.
 *
 * Role: Shows one plan from its source (a stored session, the public read
 *       link or a snapshot link) and orchestrates the planning UI: owns the
 *       DndContext (drag handling, reordering, blocks, templates, persons and
 *       teams dragged from the tool panels onto cards, rooms and teams),
 *       renders header, timeline, the tools (tool bar and panels, src/modules/tools),
 *       share dialog and banners, and wires useWorkshop + Live Mode together (bar,
 *       presenter view, the cards' live context, follow/auto-scroll, its keys).
 *       Live keeps the tools as they are. Without edit permission it renders
 *       a read-only planner: no tools, drag and drop, inline editing or
 *       editing shortcuts; Live Mode, day switching, print and export stay.
 *       Editors of a stored session get „Verlauf und Versionen“ (activity log
 *       and saved versions, usePlannerHistory). A saved version is previewed
 *       read-only through the `version` source (VersionPreviewPage): its banner,
 *       no Live Mode, the close button leads back to the current version.
 * Used by: SessionPage, PublicSessionPage, SnapshotPage, VersionPreviewPage — keyed by their source.
 */
import { useState, useCallback, useEffect, useMemo, useRef, lazy, Suspense } from 'react';
import type { CSSProperties, ReactNode } from 'react';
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
  TouchSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  DragOverlay,
  defaultAnnouncements,
} from '@dnd-kit/core';
import { PlannerPointerSensor } from '@/lib/plannerSensors';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useWorkshop } from '@/hooks/useWorkshop';
import { DragDropProvider } from '@/hooks/useDragDropContext';
import { useDragHandlers } from '@/hooks/useDragHandlers';
import { usePlannerDataActions } from '@/hooks/usePlannerDataActions';
import { useCreateSessionFromPlan } from '@/hooks/useCreateSessionFromPlan';
import { Button } from '@/components/primitives/button';
import { usePlannerPreferences } from '@/hooks/usePlannerPreferences';
import { usePlannerShortcuts } from '@/hooks/usePlannerShortcuts';
import { useUndoToast } from '@/hooks/useUndoToast';
import { useSessionCloseFlow } from '@/hooks/useSessionCloseFlow';
import { KeyboardShortcutHints } from '@/components/sections/KeyboardShortcutHints';
import { calculateEffectiveDuration } from '@/lib/workshopStorage';
import { parseWorkshopJson } from '@/lib/workshopLocalStorage';
import { generateId, type FieldVisibility, type Person, type PlanField, type WorkshopItem } from '@/types/workshop';
import { WorkshopHeader } from '@/modules/planner/WorkshopHeader';
import { Timeline } from '@/modules/timeline/Timeline';
import { PlannerTools } from '@/modules/tools/PlannerTools';
import { useToolsState } from '@/modules/tools/useToolsState';
import { chromeInset, contentInset, CSS_VARS } from '@/modules/tools/toolsLayout';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { DragOverlayContent } from '@/modules/timeline/DragOverlayContent';
import { PageFooter } from '../layout/PageFooter';
import { useLiveDay } from '@/hooks/useLiveDay';
import { useLiveFollow } from '@/hooks/useLiveFollow';
import { PlannerLiveContext, type PlannerLive } from '@/modules/planner/plannerLive';
import { LiveTabTitle } from '@/modules/planner/LiveTabTitle';
import type { LiveShortcutHandlers } from '@/hooks/useKeyboardShortcuts';
import { MINUTE_MS } from '@/lib/liveSchedule';
import { getAllItems, getDay, getDayLabel, getDayParamValue, hasAnyItems } from '@/lib/workshop-days';
import { DayBoxes } from '@/modules/planner/DayBoxes';
import { DayStrip } from '@/modules/planner/DayStrip';
import { DayControls } from '@/modules/planner/DayControls';
import { focusLastBlockTitleInput, scrollToLastBlock } from '@/lib/domUtils';
import { createBlockOfType, createItemFromLibrary, createNewBlock, createNewBreakout, createNewGroup, droppedLibraryMaterial, findItemById, getWorkshopTitle, isBlankItem, isBreakoutLaneFilled } from '@/lib/workshopUtils';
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
import { PlannerWideContext } from '@/modules/planner/plannerLayout';
import { isWideView } from '@/lib/plan-layout';
import { PlanTeamsContext } from '@/modules/planner/planTeams';
import { NO_MEMBERS, PlanMembersContext, planMembersOf } from '@/modules/planner/planMembers';
import { PlanPeopleActionsContext, type PlanPeopleActions } from '@/modules/planner/planPeople';
import { PlannerTextBurstContext, type PlannerTextBurst } from '@/modules/planner/plannerTextBurst';
import { useSessionMembers } from '@/hooks/useSessionMembers';
import {
  personLinkErrorMessage,
  personLinkFailedText,
  personLinkSuccessMessage,
  type PersonLinkFeedback,
  type PersonLinkRequest,
  type PersonMergeEnv,
} from '@/lib/personMerge';
import { PlanFieldsContext, type PlanFieldsContextValue } from '@/modules/planner/planFields';
import {
  collectAttachmentIds,
  fieldAudienceNames,
  getBuiltinFieldWidth,
  getPlanFields,
  isRestrictedField,
  personTeamViolation,
} from '@/lib/plan-fields';
import type { PeopleDrop } from '@/lib/peopleDrop';
import { peopleAnnouncements, peopleDropMessage, safePeopleT, type PeopleNames } from '@/modules/planner/peopleDropText';
import { publicAttachmentUrl, sessionAttachmentUrl, uploadAttachment } from '@/lib/api/attachments';
import { versionAttachmentUrl } from '@/lib/api/history';
import { usePlannerHistory } from '@/modules/history/usePlannerHistory';
import { safeT, versionSentenceLabel, type HistoryT } from '@/modules/history/historyFormat';
import { getTeams, isAccountId } from '@/lib/people';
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
const KEYBOARD_SENSOR_OPTIONS = { coordinateGetter: sortableKeyboardCoordinates };

interface SharingState {
  isPublic: boolean;
  hasAgendaLink?: boolean;
  hasEditLink: boolean;
  shareCount: number;
}

export interface WorkshopPlannerProps {
  /** The plan to show. Read on mount: render the planner with a `key` per source. */
  source: WorkshopSource;
  /** Version preview: its banner („Vorschau.“), in the sticky chrome where sync banners go. */
  previewBanner?: ReactNode;
  /** Version preview: the close button (and Esc) lead back to the current version. */
  onBackToCurrent?: () => void;
  /** Name of that close button („Zur aktuellen Fassung“). */
  backLabel?: string;
}

export const WorkshopPlanner = ({ source, previewBanner = null, onBackToCurrent, backLabel }: WorkshopPlannerProps) => {
  const { t } = useTranslation('common');
  const { dateLocale } = useLocale();
  const navigate = useNavigate();
  const { t: tFields } = useTranslation('fields');
  const { t: tShare } = useTranslation('share');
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
    assignPersons,
    unassignPersons,
    assignTeam,
    createPersonOnItem,
    setPersonTeam,
    addTeam,
    updateTeam,
    deleteTeam,
    addField,
    updateField,
    updateBuiltinField,
    addLibraryMaterial,
    setWideView,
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
    beginTextBurst,
    endTextBurst,
    canUndo,
    canRedo,
    latestUndoKey,
    flushPendingSave,
    restoreVersion,
    linkPersonToAccount,
    isReplacing,
    subscribeServerVersion,
    restoreNotice,
    clearRestoreNotice,
  } = useWorkshop(source);
  const showUndoToast = useUndoToast(latestUndoKey, undoStep);
  const readOnly = !canEdit;
  const sessionId = source.kind === 'session' ? source.id : null;
  // A saved version's preview: read-only, no Live Mode, its own banner and way back.
  const isVersionPreview = source.kind === 'version';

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

  const closeFlow = useSessionCloseFlow({
    getHasUnsavedCloseRisk,
    onClose: useCallback(() => navigate(ROUTES.dashboard), [navigate]),
  });

  const isLg = useIsLg();
  const isMobile = useIsMobile();
  const isMd = useMediaQuery('(min-width: 768px)');
  const isXl = useMediaQuery('(min-width: 1280px)');

  const totalDuration = calculateEffectiveDuration(activeDay.items, activeDay.workshop.startTime);
  // „Breite Ansicht“: a setting of the session (plan root, not per day), for everyone who views it.
  // The CSS applies it from lg on (`.timeline-column`); the context tells components that adapt beyond CSS.
  const wideView = isWideView(plan);
  const planHasItems = hasAnyItems(plan);
  const multiDay = days.length > 1;
  const displayTitle = getWorkshopTitle(plan.workshop.title, t);
  // An error page names its error; it is a child, so its own title would be overwritten.
  usePageTitle(
    isLoading
      ? null
      : loadError
        ? t(`errors.link.${loadError}.title`)
        : isVersionPreview
          ? t('history:preview.pageTitle', { title: displayTitle || t('planner.titlePlaceholder') })
          : displayTitle || t('planner.titlePlaceholder'),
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
    // A preview of today's plan would otherwise start its scheduled run by itself.
    enabled: !isVersionPreview,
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
  // Options memoized: new sensors would give every draggable card a new dnd-kit context
  // (all cards render again on each keystroke).
  const pointerSensorOptions = useMemo(
    () => ({ activationConstraint: { distance: readOnly ? Infinity : POINTER_DRAG_ACTIVATION_DISTANCE_PX } }),
    [readOnly],
  );
  const touchSensorOptions = useMemo(() => ({
    activationConstraint: readOnly
      ? { distance: Infinity }
      : { delay: TOUCH_DRAG_ACTIVATION_DELAY_MS, tolerance: TOUCH_DRAG_ACTIVATION_TOLERANCE_PX },
  }), [readOnly]);
  const sensors = useSensors(
    // A PointerSensor (also for touch) that asks a sideways swipe of person/team rows on touch.
    useSensor(PlannerPointerSensor, pointerSensorOptions),
    useSensor(TouchSensor, touchSensorOptions),
    useSensor(KeyboardSensor, KEYBOARD_SENSOR_OPTIONS),
  );

  // A library entry with material (the own field „Material“ since wave 6) in a plan without that
  // field: the values are not taken over; the toast offers to add the field with them (one undo
  // step; at the field limit they go to the notes). False when there is nothing to say.
  const activeDayFields = activeDay.fields;
  const handleLibraryItemAdded = useCallback((created: WorkshopItem, libraryItem: WorkshopItem): boolean => {
    const material = droppedLibraryMaterial(libraryItem, created, getPlanFields({ fields: activeDayFields }));
    if (Object.keys(material).length === 0) return false;
    toast.info(tFields('material.libraryHint'), {
      duration: 8000,
      // An open details dialog disables pointer events on the page; the action must stay clickable.
      style: { pointerEvents: 'auto' },
      action: {
        label: tFields('material.addField'),
        onClick: () => {
          if (addLibraryMaterial(material) === 'notes') toast.info(tFields('material.toNotes'));
        },
      },
    });
    return true;
  }, [activeDayFields, tFields, addLibraryMaterial]);

  const dataActions = usePlannerDataActions({ plan });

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
      void createSessionFromPlan(checked, { successMessage: t('planner.snapshotTakenOver'), origin: 'copy' });
      return;
    }
    if (source.kind === 'version') {
      // The preview holds what this person may read; files come from the session (the server checks access).
      void createSessionFromPlan(plan, {
        title: t('planner.copyTitle', { title: displayTitle }),
        successMessage: t('planner.copySaved'),
        origin: 'copy',
        ...(collectAttachmentIds(plan).length > 0 && { attachmentsFrom: { sessionId: source.sessionId } }),
      });
      return;
    }
    void createSessionFromPlan(plan, {
      title: t('planner.copyTitle', { title: displayTitle }),
      successMessage: t('planner.copySaved'),
      origin: 'copy',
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

  // „Hinzufügen“ (and the keys 1–9): appends at the end of the shown day; the panel stays open and
  // shows the new item (each returns it).
  const appendItem = useCallback((item: Omit<WorkshopItem, 'id'>): WorkshopItem => {
    const added: WorkshopItem = { ...item, id: generateId() };
    addItem(added, undefined, 'end', added.id);
    return added;
  }, [addItem]);

  const handleAddBlock = useCallback((blockTypeId: string): WorkshopItem | null => {
    const blockType = activeDay.blockTypes.find(bt => bt.id === blockTypeId);
    if (!blockType) return null;
    return appendItem(createBlockOfType(blockType, t));
  }, [appendItem, activeDay.blockTypes, t]);

  const handleAddBlockWithoutCategory = () => appendItem(createNewBlock(t));
  const handleAddGroup = () => appendItem(createNewGroup(t));
  const handleAddBreakout = () => appendItem(createNewBreakout(t));

  // A library entry with material in a plan without that field shows its toast (no success toast otherwise).
  const handleAddFromLibrary = (item: WorkshopItem): WorkshopItem => {
    const added: WorkshopItem = { ...createItemFromLibrary(item, planFields), id: generateId() };
    addItem(added, undefined, 'end', added.id);
    handleLibraryItemAdded(added, item);
    return added;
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
  // sessions (and their version previews) only: public and snapshot links never request or show account data.
  const membersSessionId = sessionId ?? (source.kind === 'version' ? source.sessionId : null);
  // A person linked to an account appears or goes (the server added it for a share, a join, a
  // transfer, or someone merged): the list of who has access may have changed too.
  const linkedAccountsKey = useMemo(
    () => (plan.persons ?? []).map((person) => person?.userId).filter(isAccountId).sort((a, b) => a - b).join(','),
    [plan.persons],
  );
  const sessionMembers = useSessionMembers(membersSessionId, {
    enabled: !isLoading && !loadError,
    refreshKey: `${sharing ? `${sharing.isPublic}|${sharing.hasEditLink}|${sharing.shareCount}` : ''}|${shareDialogCloses}|${linkedAccountsKey}`,
  });
  const currentUserId = auth?.user?.id ?? null;
  const planMembers = useMemo(
    () => (membersSessionId ? planMembersOf(sessionMembers, currentUserId) : NO_MEMBERS),
    [membersSessionId, sessionMembers, currentUserId],
  );

  // Field visibility (fields[].visibleTo): only the owner restricts fields or changes who reads them.
  const isOwner = sessionInfo?.permission === 'owner';
  const ownerId = sessionInfo?.owner?.id ?? null;
  const hiddenFieldAudiences = sessionInfo?.hiddenFieldAudiences ?? NO_AUDIENCES;

  // „Hinzufügen“ / „Zusammenlegen“ of a person with an account (wave 6, R5): on the server, as ONE
  // undo step; the toast offers Undo. Owner and editors (the server refuses an editor's merge that
  // would change who reads a restricted field).
  const handleLinkPerson = useCallback(async (request: PersonLinkRequest): Promise<PersonLinkFeedback> => {
    const outcome = await linkPersonToAccount({
      userId: request.userId,
      ...(request.personId !== undefined && { personId: request.personId, useAccountName: request.useAccountName ?? false }),
    });
    switch (outcome.status) {
      case 'linked': {
        const message = personLinkSuccessMessage(request, outcome.result, tShare);
        if (outcome.stepKey) showUndoToast(message, outcome.stepKey);
        else toast.success(message);
        return { ok: true };
      }
      case 'blocked':
        return {
          ok: false,
          message: tShare(outcome.reason === 'offline' ? 'merge.blockedOffline' : outcome.reason === 'busy' ? 'merge.blockedBusy' : 'merge.blockedUnsaved'),
        };
      case 'notLinked':
        return { ok: false, message: `${personLinkFailedText(request, tShare)} ${tShare('errors.network')}` };
      default:
        return { ok: false, message: personLinkErrorMessage(outcome.error, tShare, personLinkFailedText(request, tShare)) };
    }
  }, [linkPersonToAccount, showUndoToast, tShare]);
  // „Mit Konto zusammenlegen …“ in „Mitwirkende“ (a view of the panel): owner and editors of a stored session.
  const plannerMergeEnv = useMemo<PersonMergeEnv | null>(() => (sessionId && canEdit && planMembers.loaded
    ? {
      plan,
      members: planMembers.list,
      ownerId,
      currentUserId,
      isOwner,
      hiddenAudiences: hiddenFieldAudiences,
      link: handleLinkPerson,
    }
    : null), [sessionId, canEdit, planMembers, plan, ownerId, currentUserId, isOwner, hiddenFieldAudiences, handleLinkPerson]);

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
  // Notes (plan-wide): their width.
  const planBuiltinFields = activeDay.builtinFields;
  const builtins = useMemo<PlanFieldsContextValue['builtins']>(() => ({
    notes: { width: getBuiltinFieldWidth({ builtinFields: planBuiltinFields }, 'notes') },
  }), [planBuiltinFields]);
  // The lock of a restricted field names who besides the owner may read it (plan persons and teams).
  const planPersonList = activeDay.persons;
  const fieldAudience = useCallback((field: PlanField): string | null => {
    if (!isRestrictedField(field)) return null;
    const names = fieldAudienceNames(field, planPersonList ?? [], teams).join(', ');
    if (isOwner) return names ? tFields('visibility.badgeOwner', { names }) : tFields('visibility.badgeOwnerOnly');
    return names ? tFields('visibility.badge', { names }) : tFields('visibility.badgeOnlyOwner');
  }, [planPersonList, teams, isOwner, tFields]);
  // Everyone but the owner: moving a person into a team that would let another account read a
  // restricted field is refused by the server, so the person form (and dropping a person onto a
  // team) says so before saving. Fields hidden from this person count too: the server refuses those as well.
  const personTeamWarning = useCallback((person: Person, teamId: string | null): string | null => {
    const violation = personTeamViolation({ fields: planFieldList, persons: planPersonList }, person.id, teamId, ownerId, hiddenFieldAudiences);
    return violation ? tFields('visibility.teamChangeBlocked') : null;
  }, [planPersonList, planFieldList, ownerId, hiddenFieldAudiences, tFields]);
  const planFieldsValue = useMemo<PlanFieldsContextValue>(() => ({
    fields: planFields,
    builtins,
    // Snapshot links carry no files: their chips show the names only. A version preview
    // asks for the files that version mentions (they stay while a version holds them).
    attachmentHref: source.kind === 'session'
      ? (ref) => sessionAttachmentUrl(source.id, ref.attachmentId)
      : source.kind === 'public'
        ? (ref) => publicAttachmentUrl(source.token, ref.attachmentId)
        : source.kind === 'version'
          ? (ref) => versionAttachmentUrl(source.sessionId, source.version.id, ref.attachmentId)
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
  // The "+" on cards (and drag and drop) assign persons through these; none while read-only.
  // Assigning never changes a team, so it needs no field-visibility check (see ARCHITECTURE.md).
  const planPeopleActions = useMemo<PlanPeopleActions>(
    () => (canEdit ? { assignPersons, unassignPersons, assignTeam, createPersonOnItem } : {}),
    [canEdit, assignPersons, unassignPersons, assignTeam, createPersonOnItem],
  );
  // Typing into a text field of an item (card fields, titles) is one undo step per burst.
  const textBurst = useMemo<PlannerTextBurst>(() => ({ begin: beginTextBurst, end: endTextBurst }), [beginTextBurst, endTextBurst]);

  const handleOpenStartTime = useCallback(() => setStartTimePopoverOpen(true), []);
  const dayIds = useMemo(() => days.map((day) => day.id), [days]);

  // „Verlauf und Versionen“: editors of a stored session, on a server that has it.
  const plannerHistory = usePlannerHistory({
    sessionId,
    canEdit,
    enabled: auth?.features?.history === true,
    isLoading,
    plan,
    dayIds,
    activeDayId,
    selectDay,
    ownerName: sessionInfo?.owner?.name ?? null,
    currentUserId,
    hiddenFieldCount: hasHiddenFields ? sessionInfo?.hiddenFieldCount ?? 0 : 0,
    liveRunning: playMode.isActive,
    incomingUpdate,
    syncFailureReason,
    hasUnsyncedChanges,
    isReplacing,
    flushPendingSave,
    restoreVersion,
    subscribeServerVersion,
    pollNow,
    restoreNotice,
    clearRestoreNotice,
    latestUndoKey,
    onDownloadJson: dataActions.handleExport,
  });
  const { openHistory } = plannerHistory;
  const openHistoryFromKey = useCallback(() => openHistory(), [openHistory]);

  // Persons and teams dragged from „Mitwirkende“: each drop is one undo step with an undo toast;
  // nothing to add, an empty team or a refused team change only say so.
  const tPeople = useMemo(() => safePeopleT(((key: string, options?: Record<string, unknown>) => t(key, options)) as (key: string, options?: Record<string, unknown>) => string), [t]);
  const peopleNames: PeopleNames = { items: activeDay.items, persons: planPersonList ?? [], teams };
  const peopleNamesRef = useRef(peopleNames);
  peopleNamesRef.current = peopleNames;
  const handlePeopleDrop = useCallback((drop: PeopleDrop) => {
    if (readOnly) return;
    const names = peopleNamesRef.current;
    let stepKey: string | null = null;
    if (drop.kind === 'assign') {
      stepKey = drop.personId
        ? assignPersons(drop.itemId, [drop.personId], drop.laneIndex)
        : drop.teamId ? assignTeam(drop.itemId, drop.teamId, drop.laneIndex) : null;
      // Gone or assigned meanwhile (a change from elsewhere): nothing happened, nothing to say.
      if (!stepKey) return;
    } else if (drop.kind === 'move') {
      stepKey = setPersonTeam(drop.personId, drop.teamId);
      if (!stepKey) {
        // Refused by the field-visibility check against the last saved state (someone who is
        // not the owner, person and team still there); else gone meanwhile: nothing to say.
        const refused = !!sessionId && !isOwner
          && names.persons.some((person) => person.id === drop.personId)
          && (drop.teamId === null || names.teams.some((team) => team.id === drop.teamId));
        if (refused) toast(tFields('visibility.teamChangeBlocked'));
        return;
      }
    }
    const message = peopleDropMessage(drop, names, tPeople);
    if (!message) return;
    if (stepKey) showUndoToast(message, stepKey);
    else toast(message);
  }, [readOnly, sessionId, isOwner, assignPersons, assignTeam, setPersonTeam, showUndoToast, tPeople, tFields]);
  // Screen readers hear person/team drags in German, by name (other drags keep dnd-kit's own).
  const dndAccessibility = useMemo(
    () => ({ announcements: peopleAnnouncements(() => peopleNamesRef.current, tPeople, defaultAnnouncements) }),
    [tPeople],
  );

  const {
    activeId,
    activeData,
    activeParentId,
    dropIndicator,
    isDuplicating,
    peopleDropPreview,
    overlay: dragOverlay,
    autoScroll: dndAutoScroll,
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
    persons: planPersonList,
    teams,
    personTeamWarning: sessionId && !isOwner ? personTeamWarning : undefined,
    onPeopleDrop: handlePeopleDrop,
  });
  // Memoized: the cards read it, and a new object would render all of them on each keystroke.
  const dragDropValue = useMemo(
    () => ({ activeId, activeData, activeParentId, dropIndicator, isDuplicating }),
    [activeId, activeData, activeParentId, dropIndicator, isDuplicating],
  );

  // The tool bar and its panels (editors of a loaded plan); Live changes nothing about them.
  const tools = useToolsState({
    available: canEdit && !isLoading && !loadError,
    loaded: !isLoading && !loadError,
    isLg,
    isMd,
    emptySession: !!sessionId && !planHasItems,
    startPlan: pendingStartPlan,
  });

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
    openTool: tools.visible ? tools.shortcut : undefined,
    openStartTime: handleOpenStartTime,
    openHistory: plannerHistory.available ? openHistoryFromKey : undefined,
    undo,
    redo,
  });

  const KeyboardShortcutsDialog = useLoadedModule(keyboardShortcutsDialogLoader, shortcuts.shortcutsHelpOpen)?.KeyboardShortcutsDialog;
  const PlayModeBar = useLoadedModule(playModeBarLoader, playMode.isActive)?.PlayModeBar;
  const LivePresenterView = useLoadedModule(livePresenterLoader, presenterOpen)?.LivePresenterView;
  const ShareDialog = useLoadedModule(shareDialogLoader, shareOpen)?.ShareDialog;

  // The panel starts below the sticky chrome (its height changes with banners and the Live bar).
  useEffect(() => {
    if (!plannerHeaderHeight) return;
    document.documentElement.style.setProperty(CSS_VARS.chromeHeight, `${plannerHeaderHeight}px`);
  }, [plannerHeaderHeight]);
  useEffect(() => () => {
    document.documentElement.style.removeProperty(CSS_VARS.chromeHeight);
  }, []);

  // Blocks of a category on every day (Kategorie bearbeiten: their durations stay).
  const categoryUsage = useCallback((blockTypeId: string): number => {
    let count = 0;
    const visit = (items: readonly WorkshopItem[]) => {
      for (const item of items) {
        if (item.blockTypeId === blockTypeId) count += 1;
        if (item.children?.length) visit(item.children);
      }
    };
    visit(getAllItems(plan));
    return count;
  }, [plan]);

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
  // Teilen shows how many people it is shared with (owner and editors) or that a link is out.
  const sharedByLink = !!currentSharing && (currentSharing.isPublic || !!currentSharing.hasAgendaLink || currentSharing.hasEditLink);
  const shareCount = currentSharing && sessionInfo?.permission !== 'view' ? currentSharing.shareCount : null;

  // Room for the tools from lg: the chrome starts right of the bar; the spacer pushes the plan by the bar and an open panel.
  const toolsShown = tools.visible;
  const chromePadding = isLg ? chromeInset({ toolBar: toolsShown, collapsed: tools.collapsed }) : 0;
  const planInset = contentInset({
    toolBar: toolsShown,
    collapsed: tools.collapsed,
    panelOpen: tools.placement === 'side',
    width: isXl ? 1280 : 1024,
  });

  // The conflict comes from someone's restore of a saved version: say so (editors only get `restore`).
  const incomingRestore = incomingUpdate?.restore ?? null;
  // Names and version labels go in as plain text (safeT), never read by i18next.
  const tHistory = safeT(((key: string, options?: Record<string, unknown>) => t(`history:${key}`, options)) as HistoryT);
  const incomingRestoreLabel = incomingRestore ? versionSentenceLabel(incomingRestore.version, dateLocale, tHistory) : '';
  const incomingRestoreText = incomingRestore ? {
    title: tHistory('restore.conflictTitle'),
    hint: incomingRestore.by
      ? tHistory('restore.conflictHint', { name: incomingRestore.by.name, label: incomingRestoreLabel })
      : tHistory('restore.conflictHintUnknown', { label: incomingRestoreLabel }),
    accept: tHistory('restore.conflictAccept'),
  } : null;

  const syncBanner = isVersionPreview ? previewBanner : sessionId ? (
    <SyncStatusBanners
      incomingUpdate={!!incomingUpdate}
      incomingRestoreText={incomingRestoreText}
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
  // A version preview has its own banner instead.
  const readOnlyNotice: ReadOnlyNoticeContent | null = readOnly && !hasSyncBanner && !isVersionPreview ? (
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
    <PlannerWideContext.Provider value={wideView && isLg}>
    <PlanTeamsContext.Provider value={teams}>
    <PlanMembersContext.Provider value={planMembers}>
    <PlanFieldsContext.Provider value={planFieldsValue}>
    <PlanPeopleActionsContext.Provider value={planPeopleActions}>
    <PlannerTextBurstContext.Provider value={textBurst}>
    <DndContext
      sensors={sensors}
      collisionDetection={customCollisionDetection}
      autoScroll={dndAutoScroll}
      accessibility={dndAccessibility}
      onDragStart={handleDragStart}
      onDragOver={handleDragOver}
      onDragEnd={handleDragEnd}
      onDragCancel={handleDragCancel}
    >
      <DragDropProvider value={dragDropValue}>
        {/* Planner chrome stays at the top. */}
        <div
          ref={plannerHeaderRef}
          data-planner-chrome=""
          style={{
            '--planner-header-top': mobileHeaderHidden ? `-${actionBarHeight}px` : '0px',
            ...(chromePadding > 0 && { paddingLeft: `${chromePadding}px` }),
          } as CSSProperties}
          className="sticky top-[var(--planner-header-top)] md:top-0 z-30 print:static print:!pl-0 print:px-0 print:pt-0 transition-[top,padding-left] duration-200 ease-out motion-reduce:transition-none"
        >
          <div ref={plannerControlsRef} className="planner-chrome-row flex flex-col items-stretch gap-0 md:flex-row md:items-start md:gap-3 md:px-4 bg-card/95 backdrop-blur-sm supports-[backdrop-filter]:bg-card/80 md:bg-transparent md:backdrop-blur-none md:border-0">
            <WorkshopHeader
              metadata={activeDay.workshop}
              totalDuration={totalDuration}
              onUpdate={updateMetadata}
              startTimePopoverOpen={startTimePopoverOpen}
              onStartTimePopoverOpenChange={setStartTimePopoverOpen}
              asHeading
              titleOnly={multiDay && !isMobile}
              dayTabs={multiDay && isMobile ? <DayStrip {...dayTabsProps} /> : null}
              onAddDay={canEdit && planHasItems && !multiDay ? addFirstExtraDay : undefined}
              printDayLabel={multiDay ? getDayLabel(days, activeDayId, t) : undefined}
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
              onOpenShare={sessionId ? () => setShareOpen(true) : undefined}
              shareCount={shareCount}
              sharedByLink={sharedByLink}
              onClose={sessionId ? closeFlow.handleClose : onBackToCurrent}
              closeLabel={isVersionPreview ? backLabel : undefined}
              showLive={!isVersionPreview}
              moreMenu={{
                onOpenHistory: plannerHistory.available ? () => openHistory(undefined, { fromMenu: true }) : undefined,
                onExportCsv: dataActions.handleExportCsv,
                onExportJson: dataActions.handleExport,
                onSaveTemplate: canEdit && isLoggedIn && planHasItems ? () => dataActions.setSaveTemplateDialogOpen(true) : undefined,
                saveAsSession: isVersionPreview && isLoggedIn
                  ? { label: t('history:preview.saveAsSession'), onClick: handleSaveCopy, disabled: isSavingCopy }
                  : undefined,
                timeStrip: { checked: timeVisualizationStrip, onChange: preferences.setTimeVisualizationStrip },
                truncate: { checked: !showFullPreviewText, onChange: (checked) => preferences.setShowFullPreviewText(!checked) },
                aiSession: sessionId && canEdit ? { id: sessionId, title: displayTitle || t('planner.titlePlaceholder') } : null,
                onOpenShortcuts: shortcuts.showShortcutsHelpFromSettings,
              }}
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
          {/* Spacer (from lg): the tool bar and an open panel push the plan; the header never moves. */}
          <div
            aria-hidden="true"
            className="hidden lg:block flex-shrink-0 transition-[width] duration-200 ease-out motion-reduce:transition-none print:!hidden"
            style={{ width: `${planInset}px` }}
            data-tools-spacer=""
          />
          <PlannerTools
            tools={tools}
            isLg={isLg}
            isPhone={isMobile}
            dayLabel={multiDay ? getDayLabel(days, activeDayId, t) : null}
            add={{
              blockTypes: activeDay.blockTypes,
              onAddBlockOfType: handleAddBlock,
              onAddBlock: handleAddBlockWithoutCategory,
              onAddGroup: handleAddGroup,
              onAddBreakout: handleAddBreakout,
              onAddFromLibrary: handleAddFromLibrary,
            }}
            people={{
              persons: activeDay.persons || [],
              teams,
              onAddPerson: addPerson,
              onUpdatePerson: updatePerson,
              onDeletePerson: handleDeletePerson,
              onAddTeam: addTeam,
              onUpdateTeam: updateTeam,
              onDeleteTeam: handleDeleteTeam,
              personTeamWarning: sessionId && !isOwner ? personTeamWarning : undefined,
              mergeEnv: plannerMergeEnv,
            }}
            setup={{
              blockTypes: activeDay.blockTypes,
              categoryUsage,
              fields: planFields,
              notesWidth: builtins.notes.width,
              onAddBlockType: addBlockType,
              onUpdateBlockType: updateBlockType,
              onDeleteBlockType: handleDeleteBlockType,
              onAddField: addField,
              onUpdateField: updateField,
              onMoveField: moveField,
              onDeleteField: handleDeleteField,
              onUpdateNotes: (updates) => updateBuiltinField('notes', updates),
              canUploadFiles: attachmentMaxBytes > 0,
              maxFields: fieldLimit,
              visibility: isOwner ? { persons: activeDay.persons || [], teams } : undefined,
              fieldAudience,
              wideView,
              onSetWideView: setWideView,
            }}
          />
          {KeyboardShortcutsDialog && (
            <KeyboardShortcutsDialog open={shortcuts.shortcutsHelpOpen} onOpenChange={shortcuts.setShortcutsHelpOpen} />
          )}
          {shortcuts.altHintsVisible && <KeyboardShortcutHints />}
          {/* Main content */}
          <div className="flex-1 min-w-0">
            <div
              ref={timelineContentRef}
              data-testid="timeline-content"
              // Layout hooks for `src/index.css` (screens from lg): „Breite Ansicht“ widens the timeline column;
              // the time strip (always) gets room reserved so it never covers cards.
              data-wide-view={wideView ? '' : undefined}
              data-time-strip={timeVisualizationStrip && isLg ? '' : undefined}
              className="timeline-content mx-auto px-4 sm:px-6 md:px-0 overflow-x-clip lg:overflow-x-visible"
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
      {/* Persons and teams: no drop animation (it would fly back into the panel), never hit by the pointer. */}
      <DragOverlay dropAnimation={dragOverlay.dropAnimation} className={dragOverlay.className}>
        {activeId && (
          <DragOverlayContent
            activeId={activeId}
            activeData={activeData}
            items={activeDay.items}
            blockTypes={activeDay.blockTypes}
            isDuplicating={isDuplicating}
            persons={planPersonList}
            teams={teams}
            peopleDropPreview={peopleDropPreview}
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
          onLinkPerson={handleLinkPerson}
          hiddenFieldAudiences={hiddenFieldAudiences}
          // A share added or removed, a transfer: the server changed the persons – show it now.
          onSessionDataChanged={() => void pollNow()}
          // The planner has its exports in the header's „…“.
          showExports={false}
        />
      )}
      {plannerHistory.sheet}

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
    </PlannerTextBurstContext.Provider>
    </PlanPeopleActionsContext.Provider>
    </PlanFieldsContext.Provider>
    </PlanMembersContext.Provider>
    </PlanTeamsContext.Provider>
    </PlannerWideContext.Provider>
    </PlannerReadOnlyContext.Provider>
  );
};
