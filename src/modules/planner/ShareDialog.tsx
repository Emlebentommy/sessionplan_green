/**
 * ShareDialog — Sharing and exporting a session: a dialog on desktop, a
 * drawer on phones.
 *
 * The owner manages the people the session is shared with (view or edit),
 * the public read link, the Ablauf-Link (agenda only), edit-by-link and can
 * transfer the ownership. Everyone
 * else sees who owns the session and their own permission, and can remove it
 * from their list. Everybody gets the snapshot link (the current state inside
 * the link, no login needed) and the exports.
 *
 * Without `plan` (session overview) the dialog loads the session itself for
 * the snapshot link and the exports; printing is only offered with `plan`.
 *
 * Wave 6: everyone who may edit sees, per account with access, how it stands
 * among the persons of the plan („Mitwirkende“) and can add it or merge it
 * with a person without account (owner: in the people list; editors: in
 * their own section). In the planner that runs through `onLinkPerson` (one
 * undo step); on the overview the dialog sends it and shows the answer.
 * Used by: WorkshopPlanner (with the open plan), the session overview.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Braces, FileSpreadsheet, Loader2, LogOut, Printer, RotateCw } from 'lucide-react';
import { UserAvatar } from '@/components/atoms/UserAvatar';
import { Button } from '@/components/primitives/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/primitives/dialog';
import { Drawer, DrawerContent, DrawerDescription, DrawerHeader, DrawerTitle } from '@/components/primitives/drawer';
import { LinkSection } from '@/components/share/LinkSection';
import { MemberPersonsSection } from '@/components/share/MemberPersonsSection';
import { PeopleSection } from '@/components/share/PeopleSection';
import { ShareSection } from '@/components/share/ShareParts';
import { TransferSection } from '@/components/share/TransferSection';
import { useOptionalAuth } from '@/contexts/AuthContext';
import { useLocale } from '@/contexts/LocaleContext';
import { useIsMobile } from '@/hooks/use-mobile';
import { useCopiedState } from '@/hooks/useCopiedState';
import { usePlanExports } from '@/hooks/usePlanExports';
import { describeShareError, useSessionSharing, type SharingSummary } from '@/hooks/useSessionSharing';
import { useSessionMembers } from '@/hooks/useSessionMembers';
import { getSession, linkSessionPerson } from '@/lib/api/sessions';
import type { SessionDetail, SessionPermission, UserRef, UserSearchResult } from '@/lib/api/types';
import {
  personLinkErrorMessage,
  personLinkFailedText,
  personLinkSuccessMessage,
  type MergeMember,
  type PersonLinkFeedback,
  type PersonLinkRequest,
  type PersonMergeEnv,
} from '@/lib/personMerge';
import { usePlanMembers } from '@/modules/planner/planMembers';
import { ROUTES } from '@/lib/routes';
import { getDayParamValue, getDays } from '@/lib/workshop-days';
import { buildSnapshotUrl } from '@/lib/workshopUrl';
import { hasAttachmentValues, hasRestrictedFields } from '@/lib/plan-fields';
import { normalizeInboundPlan } from '@/lib/workshopUtils';
import { ConfirmDialog } from '@/components/atoms/ConfirmDialog';
import type { FieldVisibility, WorkshopData } from '@/types/workshop';
import { CopyButton } from './CopyButton';

export interface ShareDialogProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  sessionId: string;
  title: string;
  permission: SessionPermission;
  /** The plan as shown; absent (overview) → the dialog loads the session itself. */
  plan?: WorkshopData;
  /** Day a snapshot link of a multi-day plan opens with. */
  activeDayId?: string;
  /** Default: download the plan as JSON. */
  onExportJson?(): void;
  /** Default: download the plan as CSV. */
  onExportCsv?(): void;
  /** Reports changed sharing settings (people, public and edit link), also after loading them. */
  onSharingChanged?(state: SharingSummary): void;
  /** Owner of a session shared with the caller; absent → loaded with the session. */
  owner?: UserRef | null;
  /** After the caller removed the session from their list (dialog already closed). Default: go to the overview. */
  onLeft?(): void;
  /** After the owner handed the session over; `session` is the caller's new view (`edit`). */
  onTransferred?(session: SessionDetail): void;
  /**
   * Planner: „Hinzufügen“ / „Zusammenlegen“ of a person with an account
   * through the open plan (one undo step, toast). Absent (overview): the
   * dialog sends it itself and shows the answer.
   */
  onLinkPerson?(request: PersonLinkRequest): Promise<PersonLinkFeedback>;
  /** Audiences of the fields hidden from the caller (planner: the session info); default: from the loaded session. */
  hiddenFieldAudiences?: readonly FieldVisibility[];
  /**
   * The server changed the plan's persons (a share added or removed, a
   * transfer): e.g. the planner polls at once. The overview reloads its copy.
   */
  onSessionDataChanged?(): void;
  /**
   * The „Export“ section (print, JSON, CSV). Default true (overview); the
   * planner has its exports in the header's „…“ and leaves it out.
   */
  showExports?: boolean;
}

/** Leaves the closing dialog's overlay out of the printout. */
const PRINT_AFTER_CLOSE_MS = 300;

type DetailState = { status: 'idle' | 'loading' | 'error' } | { status: 'ready'; session: SessionDetail };

const withNormalizedData = (session: SessionDetail): SessionDetail => ({ ...session, data: normalizeInboundPlan(session.data) });

/**
 * Loads the session when the caller lacks the plan or the owner. `refresh`
 * loads it again in the background (the shown copy stays until then);
 * `replace` takes a session the server answered with.
 */
const useSessionDetail = (enabled: boolean, sessionId: string) => {
  const [state, setState] = useState<DetailState>({ status: 'idle' });
  const [attempt, setAttempt] = useState(0);
  const [refreshes, setRefreshes] = useState(0);

  useEffect(() => {
    if (!enabled || refreshes === 0) return;
    let cancelled = false;
    getSession(sessionId, { retries: 1 }).then(
      (session) => {
        if (!cancelled) setState({ status: 'ready', session: withNormalizedData(session) });
      },
      () => {
        // A failed refresh keeps the copy shown.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, sessionId, refreshes]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setState({ status: 'loading' });
    getSession(sessionId, { retries: 1 }).then(
      (session) => {
        if (!cancelled) setState({ status: 'ready', session: { ...session, data: normalizeInboundPlan(session.data) } });
      },
      () => {
        if (!cancelled) setState({ status: 'error' });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled, sessionId, attempt]);

  const refresh = useCallback(() => setRefreshes((value) => value + 1), []);
  const replace = useCallback((session: SessionDetail) => setState({ status: 'ready', session: withNormalizedData(session) }), []);

  return {
    session: state.status === 'ready' && state.session.id === sessionId ? state.session : null,
    hasError: state.status === 'error',
    retry: () => setAttempt((value) => value + 1),
    refresh,
    replace,
  };
};

const NO_AUDIENCES: readonly FieldVisibility[] = [];

/** "Stand: heute, 14:32 Uhr" or "Stand: 24.11.2026, 14:32". */
const formatStand = (lastModified: string, dateLocale: string, t: TFunction<'share'>) => {
  const date = new Date(lastModified);
  if (Number.isNaN(date.getTime())) return null;
  if (date.toDateString() === new Date().toDateString()) {
    return t('snapshot.standToday', { time: date.toLocaleTimeString(dateLocale, { hour: '2-digit', minute: '2-digit' }) });
  }
  return t('snapshot.stand', { date: date.toLocaleString(dateLocale, { dateStyle: 'medium', timeStyle: 'short' }) });
};

const Loading = ({ label }: { label: string }) => (
  <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
    {label}
  </p>
);

const LoadFailed = ({ message, detail, onRetry }: { message: string; detail?: string | null; onRetry(): void }) => {
  const { t } = useTranslation('share');
  return (
    <div role="alert" className="space-y-3 text-sm">
      <p className="text-destructive-text">
        {message}
        {detail && <span className="block text-muted-foreground">{detail}</span>}
      </p>
      <Button type="button" variant="outline" size="sm" className="gap-2" onClick={onRetry}>
        <RotateCw className="h-4 w-4" aria-hidden="true" />
        {t('retry')}
      </Button>
    </div>
  );
};

interface CopiesSectionsProps extends Pick<ShareDialogProps, 'activeDayId' | 'onExportJson' | 'onExportCsv' | 'showExports'> {
  plan: WorkshopData | null;
  hasError: boolean;
  onRetry(): void;
  /** The plan is the one open in the planner: printing prints it. */
  onPrint?(): void;
}

/** Snapshot link and exports: for everyone who can open the session. */
const CopiesSections = ({ plan, hasError, onRetry, activeDayId, onExportJson, onExportCsv, onPrint, showExports = true }: CopiesSectionsProps) => {
  const { t } = useTranslation('share');
  const { t: tFields } = useTranslation('fields');
  const { dateLocale } = useLocale();
  const { exportJson, exportCsv } = usePlanExports();
  const [copied, triggerCopied, resetCopied] = useCopiedState();

  if (!plan) {
    return (
      <ShareSection title={t('snapshot.title')}>
        {hasError
          ? <LoadFailed message={t('sessionLoadFailed')} onRetry={onRetry} />
          : <Loading label={t('sessionLoading')} />}
      </ShareSection>
    );
  }

  const stand = plan.workshop.lastModified ? formatStand(plan.workshop.lastModified, dateLocale, t) : null;
  const copySnapshotLink = async () => {
    const url = buildSnapshotUrl(plan, activeDayId ? getDayParamValue(plan, activeDayId) : null);
    try {
      if (!url) throw new Error('Plan could not be encoded');
      await navigator.clipboard.writeText(url);
      triggerCopied();
    } catch {
      resetCopied();
      toast.error(t('links.copyFailed'));
    }
  };

  return (
    <>
      <ShareSection title={t('snapshot.title')} aside={stand && <span className="text-xs text-muted-foreground">{stand}</span>}>
        <p className="text-sm text-muted-foreground">{t('snapshot.description')}</p>
        {hasAttachmentValues(plan) && <p className="text-xs text-muted-foreground">{tFields('share.snapshotWithoutFiles')}</p>}
        {/* Snapshot links are anonymous: restricted fields stay out (buildSnapshotUrl). */}
        {hasRestrictedFields(plan) && <p className="text-xs text-muted-foreground">{tFields('share.snapshotRestricted')}</p>}
        <CopyButton copied={copied} label={t('snapshot.copy')} copiedLabel={t('snapshot.copied')} onClick={copySnapshotLink} />
        <span className="sr-only" aria-live="polite">{copied ? t('snapshot.copied') : ''}</span>
      </ShareSection>
      {showExports && <ShareSection title={t('export.title')}>
        <div className="flex flex-wrap gap-2">
          {onPrint && (
            <Button type="button" variant="outline" size="sm" className="justify-start gap-2" onClick={onPrint}>
              <Printer className="h-4 w-4" aria-hidden="true" />
              {t('export.print')}
            </Button>
          )}
          <Button type="button" variant="outline" size="sm" className="justify-start gap-2" onClick={onExportJson ?? (() => exportJson(plan))}>
            <Braces className="h-4 w-4" aria-hidden="true" />
            {t('export.json')}
          </Button>
          <Button type="button" variant="outline" size="sm" className="justify-start gap-2" onClick={onExportCsv ?? (() => exportCsv(plan))}>
            <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
            {t('export.csv')}
          </Button>
        </div>
      </ShareSection>}
    </>
  );
};

interface SharedWithYouSectionProps {
  title: string;
  permission: Exclude<SessionPermission, 'owner'>;
  owner: UserRef | null;
  isLoadingOwner: boolean;
  onLeave(): Promise<void>;
}

/** What a person the session is shared with sees instead of the owner's controls. */
const SharedWithYouSection = ({ title, permission, owner, isLoadingOwner, onLeave }: SharedWithYouSectionProps) => {
  const { t } = useTranslation('share');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const leave = async () => {
    setBusy(true);
    try {
      await onLeave();
    } finally {
      setBusy(false);
    }
  };

  return (
    <ShareSection title={t('shared.title')}>
      {isLoadingOwner ? (
        <Loading label={t('sessionLoading')} />
      ) : (
        <div className="flex items-start gap-3">
          {owner && <UserAvatar user={owner} />}
          <div className="min-w-0 space-y-1 text-sm">
            <p>
              {owner ? t('shared.ownedBy', { name: owner.name }) : t('shared.sharedWithYou')}{' '}
              {t(`shared.yourPermission.${permission}`)}
            </p>
            <p className="text-muted-foreground">
              {owner ? t('shared.ownerManages', { name: owner.name }) : t('shared.ownerManagesUnknown')}
            </p>
          </div>
        </div>
      )}
      <Button type="button" variant="outline" size="sm" className="gap-2" disabled={busy} aria-busy={busy} onClick={() => setConfirmOpen(true)}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <LogOut className="h-4 w-4" aria-hidden="true" />}
        {t('shared.leave')}
      </Button>
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={t('shared.leaveConfirm.title', { session: title })}
        description={owner
          ? t('shared.leaveConfirm.description', { name: owner.name })
          : t('shared.leaveConfirm.descriptionUnknown')}
        confirmLabel={t('shared.leaveConfirm.confirm')}
        cancelLabel={t('cancel')}
        onConfirm={() => void leave()}
      />
    </ShareSection>
  );
};

export const ShareDialog = ({
  open,
  onOpenChange,
  sessionId,
  title,
  permission: permissionProp,
  plan,
  activeDayId,
  onExportJson,
  onExportCsv,
  onSharingChanged,
  owner: ownerProp,
  onLeft,
  onTransferred,
  onLinkPerson,
  hiddenFieldAudiences,
  onSessionDataChanged,
  showExports = true,
}: ShareDialogProps) => {
  const { t } = useTranslation('share');
  const { t: tFields } = useTranslation('fields');
  const isMobile = useIsMobile();
  const navigate = useNavigate();
  const currentUser = useOptionalAuth()?.user ?? null;

  // After a transfer the caller may still pass `owner` until it reloads.
  const [transferred, setTransferred] = useState<SessionDetail | null>(null);
  const handedOver = transferred?.id === sessionId ? transferred : null;
  const permission = handedOver?.permission ?? permissionProp;
  const isOwner = permission === 'owner';

  const needsDetail = !plan || (!isOwner && !handedOver && ownerProp === undefined);
  const detail = useSessionDetail(open && needsDetail, sessionId);
  const { refresh: refreshDetail, replace: replaceDetail } = detail;
  // After a share change the server may have changed the persons: the planner polls, the overview reloads its copy.
  const handleSessionDataChanged = useCallback(() => {
    onSessionDataChanged?.();
    if (!plan) refreshDetail();
  }, [onSessionDataChanged, plan, refreshDetail]);
  const sharing = useSessionSharing(sessionId, { enabled: open && isOwner, onSharingChanged, onSessionDataChanged: handleSessionDataChanged });
  const shownPlan = plan ?? detail.session?.data ?? null;
  const owner = handedOver?.owner ?? (ownerProp === undefined ? detail.session?.owner ?? null : ownerProp);
  const isLoadingOwner = !isOwner && !handedOver && ownerProp === undefined && !detail.session && !detail.hasError;

  // ── Persons for accounts with access („Mitwirkende“, wave 6) ──
  const canEdit = permission === 'owner' || permission === 'edit';
  // Editors: the accounts with access (the planner knows them already; the overview loads them).
  const planMembers = usePlanMembers();
  const fetchedMembers = useSessionMembers(sessionId, { enabled: open && permission === 'edit' && !planMembers.loaded });
  const ownerMembers = useMemo<MergeMember[] | null>(() => {
    if (!isOwner || sharing.status !== 'ready') return null;
    const self = currentUser ? [{ id: currentUser.id, name: currentUser.name, avatarUrl: currentUser.avatarUrl, email: currentUser.email }] : [];
    return [...self, ...sharing.shares.map((share) => share.user)];
  }, [isOwner, sharing.status, sharing.shares, currentUser]);
  const editorMembers = planMembers.loaded ? planMembers.list : fetchedMembers;
  const mergeMembers = isOwner ? ownerMembers : editorMembers;
  const ownerId = isOwner ? currentUser?.id ?? null : owner?.id ?? detail.session?.owner?.id ?? null;
  const audiences = hiddenFieldAudiences ?? detail.session?.hiddenFieldAudiences ?? NO_AUDIENCES;
  const linkOnServer = useCallback(async (request: PersonLinkRequest): Promise<PersonLinkFeedback> => {
    try {
      const result = await linkSessionPerson(sessionId, {
        userId: request.userId,
        ...(request.personId !== undefined && { personId: request.personId, useAccountName: request.useAccountName ?? false }),
      });
      replaceDetail(result.session);
      toast.success(personLinkSuccessMessage(request, result, t));
      return { ok: true };
    } catch (error) {
      return { ok: false, message: personLinkErrorMessage(error, t, personLinkFailedText(request, t)) };
    }
  }, [sessionId, replaceDetail, t]);
  const link = onLinkPerson ?? linkOnServer;
  const mergeEnv = useMemo<PersonMergeEnv | null>(() => (canEdit && shownPlan && mergeMembers
    ? {
      plan: shownPlan,
      members: mergeMembers,
      ownerId,
      currentUserId: currentUser?.id ?? null,
      isOwner,
      hiddenAudiences: audiences,
      link,
    }
    : null), [canEdit, shownPlan, mergeMembers, ownerId, currentUser, isOwner, audiences, link]);

  const handleTransfer = async (to: UserSearchResult) => {
    const session = await sharing.transfer({ id: to.id, name: to.name });
    if (!session) return;
    setTransferred(session);
    onTransferred?.(session);
  };

  const handleLeave = async () => {
    if (!(await sharing.leave())) return;
    onOpenChange(false);
    if (onLeft) onLeft();
    else navigate(ROUTES.dashboard);
  };

  const handlePrint = () => {
    onOpenChange(false);
    window.setTimeout(() => window.print(), PRINT_AFTER_CLOSE_MS);
  };

  let ownerControls: ReactNode = null;
  if (isOwner) {
    if (sharing.status === 'ready') {
      ownerControls = (
        <>
          <PeopleSection sharing={sharing} owner={currentUser} merge={mergeEnv} />
          <LinkSection
            kind="public"
            link={sharing.publicLink}
            onChange={(action) => void sharing.changeLink('public', action)}
            // Files of the plan can be downloaded through the link as well.
            note={shownPlan && hasAttachmentValues(shownPlan) ? tFields('share.publicLinkAttachments') : undefined}
            notes={[shownPlan && hasRestrictedFields(shownPlan) ? tFields('share.publicLinkRestricted') : null]}
          />
          <LinkSection
            kind="agenda"
            link={sharing.agendaLink}
            onChange={(action) => void sharing.changeLink('agenda', action)}
            notes={[
              t('links.agenda.audience'),
              shownPlan && !getDays(shownPlan).some((day) => day.startTime) ? t('links.agenda.noStartTime') : null,
            ]}
            preview
          />
          <LinkSection
            kind="edit"
            link={sharing.editLink}
            onChange={(action) => void sharing.changeLink('edit', action)}
            notes={[shownPlan && hasRestrictedFields(shownPlan) ? tFields('share.editLinkRestricted') : null]}
          />
        </>
      );
    } else {
      ownerControls = (
        <ShareSection title={t('people.title')}>
          {sharing.status === 'error' ? (
            <LoadFailed
              message={t('sharesLoadFailed')}
              detail={describeShareError(sharing.loadError, t)}
              onRetry={sharing.reload}
            />
          ) : (
            <Loading label={t('sharesLoading')} />
          )}
        </ShareSection>
      );
    }
  }

  const heading = t('heading', { title });
  const description = isOwner ? t('description.owner') : t('description.shared');
  const body = (
    // min-w-0: a grid item of DialogContent – long names (merge form) wrap instead of widening the dialog.
    <div className="min-w-0 space-y-5" data-share-body="">
      {isOwner ? ownerControls : (
        <SharedWithYouSection
          title={title}
          permission={permission as Exclude<SessionPermission, 'owner'>}
          owner={owner}
          isLoadingOwner={isLoadingOwner}
          onLeave={handleLeave}
        />
      )}
      {permission === 'edit' && <MemberPersonsSection env={mergeEnv} failed={!plan && detail.hasError} />}
      <CopiesSections
        plan={shownPlan}
        hasError={detail.hasError}
        onRetry={detail.retry}
        activeDayId={activeDayId}
        onExportJson={onExportJson}
        onExportCsv={onExportCsv}
        onPrint={plan ? handlePrint : undefined}
        showExports={showExports}
      />
      {isOwner && sharing.status === 'ready' && (
        <TransferSection title={title} ownerId={currentUser?.id ?? null} onTransfer={handleTransfer} />
      )}
    </div>
  );

  // Escape in an open people search closes the result list, not the dialog; in a merge form it closes the form.
  const keepOpenForCombobox = (event: KeyboardEvent) => {
    const target = event.target;
    if (target instanceof HTMLElement && target.getAttribute('role') === 'combobox' && target.getAttribute('aria-expanded') === 'true') {
      event.preventDefault();
    }
    if (target instanceof Element && target.closest('[data-inline-form]')) event.preventDefault();
  };

  if (isMobile) {
    return (
      <Drawer open={open} onOpenChange={onOpenChange}>
        <DrawerContent
          className="max-h-[92dvh] print:hidden"
          onEscapeKeyDown={keepOpenForCombobox}
          // No keyboard popping up on open: focus the drawer, not the search field.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement | null)?.focus();
          }}
        >
          <DrawerHeader className="text-left">
            <DrawerTitle className="truncate">{heading}</DrawerTitle>
            <DrawerDescription>{description}</DrawerDescription>
          </DrawerHeader>
          <div className="overflow-y-auto px-4 pb-6">{body}</div>
        </DrawerContent>
      </Drawer>
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg print:hidden" onEscapeKeyDown={keepOpenForCombobox}>
        <DialogHeader>
          <DialogTitle className="truncate pr-6">{heading}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
};
