/**
 * `/` – the session overview: own sessions and sessions shared with the
 * person, with search, filter and order; open, rename, duplicate, share,
 * delete or remove from the list; mark favourites (pinned at the top) and
 * archive sessions (per person: only hidden from this person's overview,
 * shown under the filter „Archiv“); start a new session (empty, from a
 * template, from a JSON file or by dropping one on the page, or via an AI
 * assistant connected over MCP – the dialog explains how);
 * and the one-time takeover of sessions earlier versions kept in this browser.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@/contexts/AuthContext';
import { useLocale } from '@/contexts/LocaleContext';
import { useJsonFileDrop } from '@/hooks/useJsonFileDrop';
import { usePageTitle } from '@/hooks/usePageTitle';
import { createModuleLoader, useLoadedModule } from '@/lib/lazy-module';
import type { SessionSummary } from '@/lib/api/types';
import { getWorkshopTitle } from '@/lib/workshopUtils';
import { FileDropOverlay } from '@/components/atoms/FileDropOverlay';
import { ConfirmDialog } from '@/modules/sidebar/atoms/ConfirmDialog';
import { describeSessionError } from '@/components/dashboard/dashboardErrors';
import { ArchivedMatchesHint, LoadFailed, NoMatches, NoSessions } from '@/components/dashboard/DashboardEmptyState';
import { LegacyImportBanner } from '@/components/dashboard/LegacyImportBanner';
import { NewSessionMenu } from '@/components/dashboard/NewSessionMenu';
import { RenameSessionDialog } from '@/components/dashboard/RenameSessionDialog';
import { SessionList, SessionListSkeleton } from '@/components/dashboard/SessionList';
import { SessionToolbar } from '@/components/dashboard/SessionToolbar';
import { TemplatePickerDialog } from '@/components/dashboard/TemplatePickerDialog';
import {
  countArchivedMatches,
  countByFilter,
  isFavorite,
  selectSessions,
  toSummary,
} from '@/components/dashboard/sessionListModel';
import { useDashboardSessions } from '@/components/dashboard/useDashboardSessions';
import { useListView } from '@/components/dashboard/useListView';
import { useNewSessionActions } from '@/components/dashboard/useNewSessionActions';

const shareDialogLoader = createModuleLoader(() => import('@/modules/planner/ShareDialog'));
const aiConnectLoader = createModuleLoader(() => import('@/components/ai/AiConnectDialog'));

/** "vor 5 Minuten" stays correct while the page is open. */
const NOW_TICK_MS = 60_000;

const useNow = (): number => {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), NOW_TICK_MS);
    return () => window.clearInterval(id);
  }, []);
  return now;
};

type PendingConfirm = { kind: 'delete' | 'leave'; session: SessionSummary };

/** Deleting also ends access for others: people, the public link, the Ablauf-Link or edit-by-link. */
const isSharedSomehow = (session: SessionSummary): boolean =>
  session.shareCount > 0 || session.isPublic || session.hasAgendaLink === true || session.hasEditLink;

/** The actions button of a row (`SessionRow` marks it with `data-session-actions`). */
const rowActionsButton = (id: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>('[data-session-actions]')].find((element) => element.dataset.sessionActions === id) ?? null;

/** The star of a row (`SessionRow` marks it with `data-favorite-toggle`). */
const rowFavoriteButton = (id: string): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>('[data-favorite-toggle]')].find((element) => element.dataset.favoriteToggle === id) ?? null;

export default function DashboardPage() {
  const { t } = useTranslation('dashboard');
  const { t: tCommon } = useTranslation('common');
  const { user, mcp } = useAuth();
  const { locale, dateLocale } = useLocale();
  const now = useNow();
  usePageTitle(t('title'));

  const displayTitle = useCallback((title: string) => getWorkshopTitle(title, tCommon), [tCommon]);
  const titleOf = useCallback((session: SessionSummary) => displayTitle(session.title), [displayTitle]);

  const list = useDashboardSessions({ displayTitle });
  const create = useNewSessionActions();
  const { view, setQuery, setFilter, setSort, resetSearch } = useListView();

  const [renaming, setRenaming] = useState<SessionSummary | null>(null);
  // Kept after closing, so the text does not change during the closing animation.
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sharing, setSharing] = useState<SessionSummary | null>(null);
  const [shareOpen, setShareOpen] = useState(false);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [aiConnectOpen, setAiConnectOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // Archiving or restoring takes the row out of the shown list: focus moves on (see below).
  const focusAfterRemovalRef = useRef<{ removedId: string; nextId: string | null } | null>(null);
  // Starring moves the row between "Favoriten" and "Weitere Sessions", which renders it anew.
  const focusAfterFavoriteRef = useRef<{ id: string; favorite: boolean; via: 'star' | 'menu' } | null>(null);
  const [favoriteAnnouncement, setFavoriteAnnouncement] = useState('');

  const ShareDialog = useLoadedModule(shareDialogLoader, sharing !== null)?.ShareDialog;
  const AiConnectDialog = useLoadedModule(aiConnectLoader, aiConnectOpen)?.AiConnectDialog;

  const { isDraggingJson } = useJsonFileDrop({ enabled: !create.isCreating, onDropFile: create.importFile });

  const counts = useMemo(() => countByFilter(list.sessions), [list.sessions]);
  const visible = useMemo(
    () => selectSessions(list.sessions, view, { locale, titleOf }),
    [list.sessions, view, locale, titleOf],
  );
  const isSearching = view.query.trim() !== '' || view.filter !== 'all';
  const archivedMatches = useMemo(
    () => (view.filter === 'archived' ? 0 : countArchivedMatches(list.sessions, view, titleOf)),
    [list.sessions, view, titleOf],
  );
  const showArchive = () => setFilter('archived');

  // The row is gone (its menu and button with it): focus the next row's actions, else the heading.
  useEffect(() => {
    const pending = focusAfterRemovalRef.current;
    if (!pending || visible.some((session) => session.id === pending.removedId)) return;
    focusAfterRemovalRef.current = null;
    // After the closing menu has tried to return focus to its (removed) trigger.
    window.setTimeout(() => {
      const target = (pending.nextId ? rowActionsButton(pending.nextId) : null) ?? headingRef.current;
      target?.focus();
    }, 0);
  }, [visible]);

  // The moved row's star (or, after the menu, its actions button) gets the focus back, and the
  // change is announced: otherwise the focus would fall to the page and nothing would be said.
  useEffect(() => {
    const pending = focusAfterFavoriteRef.current;
    if (!pending) return;
    const session = visible.find((entry) => entry.id === pending.id);
    if (session && isFavorite(session) !== pending.favorite) return;
    focusAfterFavoriteRef.current = null;
    if (!session) return;
    setFavoriteAnnouncement(t(pending.favorite ? 'actions.favorited' : 'actions.unfavorited', { title: titleOf(session) }));
    // After a closing menu has tried to return focus to its (re-rendered) trigger.
    window.setTimeout(() => {
      const target = pending.via === 'star' ? rowFavoriteButton(pending.id) : rowActionsButton(pending.id);
      if (target && document.activeElement !== target) target.focus();
    }, 0);
  }, [visible, t, titleOf]);

  const toggleFavorite = (session: SessionSummary) => {
    const favorite = !isFavorite(session);
    const active = document.activeElement;
    const via = active instanceof HTMLElement && active.closest('[role="menu"]') ? 'menu' : 'star';
    focusAfterFavoriteRef.current = { id: session.id, favorite, via };
    void list.setFavorite(session.id, favorite);
  };

  const setArchived = (session: SessionSummary, archived: boolean) => {
    const index = visible.findIndex((entry) => entry.id === session.id);
    const next = index < 0 ? null : visible[index + 1] ?? visible[index - 1] ?? null;
    focusAfterRemovalRef.current = { removedId: session.id, nextId: next?.id ?? null };
    void list.setArchived(session.id, archived);
  };

  const pickFile = () => fileInputRef.current?.click();

  const openShare = (session: SessionSummary) => {
    setSharing(session);
    setShareOpen(true);
  };

  const handleShareOpenChange = (open: boolean) => {
    setShareOpen(open);
    // Sharing may have changed more than the indicators (e.g. the owner).
    if (!open) void list.reload({ quiet: true });
  };

  const askToConfirm = (kind: PendingConfirm['kind'], session: SessionSummary) => {
    setConfirm({ kind, session });
    setConfirmOpen(true);
  };

  const runConfirmed = () => {
    if (!confirm) return;
    if (confirm.kind === 'delete') void list.remove(confirm.session.id);
    else void list.leave(confirm.session.id);
  };

  // The share dialog follows the entry, e.g. after its indicators changed.
  const sharedEntry = sharing ? list.sessions.find((session) => session.id === sharing.id) ?? sharing : null;

  const renderContent = () => {
    if (list.status === 'loading') return <SessionListSkeleton />;
    if (list.status === 'error') {
      return <LoadFailed message={describeSessionError(list.loadError, 'load', t)} onRetry={() => void list.reload()} />;
    }
    if (list.sessions.length === 0) {
      return (
        <NoSessions
          onCreate={() => void create.createEmpty()}
          onFromTemplate={() => setTemplatesOpen(true)}
          onImport={pickFile}
          isCreating={create.isCreating}
        />
      );
    }
    return (
      <>
        <SessionToolbar
          query={view.query}
          onQueryChange={setQuery}
          filter={view.filter}
          onFilterChange={setFilter}
          counts={counts}
          sort={view.sort}
          onSortChange={setSort}
        />
        <p className="sr-only" aria-live="polite">
          {isSearching ? t('list.resultCount', { count: visible.length }) : ''}
        </p>
        <p className="sr-only" aria-live="polite" data-favorite-announcement="">
          {favoriteAnnouncement}
        </p>
        <div className="mt-4 space-y-3">
          {view.filter === 'archived' && <p className="text-sm text-muted-foreground">{t('archive.hint')}</p>}
          {visible.length === 0 ? (
            <NoMatches
              query={view.query}
              filter={view.filter}
              onReset={resetSearch}
              onCreate={() => void create.createEmpty()}
              isCreating={create.isCreating}
              archivedMatches={archivedMatches}
              onShowArchive={showArchive}
            />
          ) : (
            <>
              <SessionList
                sessions={visible}
                titleOf={titleOf}
                currentUserId={user?.id ?? null}
                now={now}
                dateLocale={dateLocale}
                busyIds={list.busyIds}
                pinFavorites={view.filter !== 'archived'}
                onRename={setRenaming}
                onDuplicate={(session) => void list.duplicate(session.id)}
                onShare={openShare}
                onDelete={(session) => askToConfirm('delete', session)}
                onLeave={(session) => askToConfirm('leave', session)}
                onToggleFavorite={toggleFavorite}
                onArchive={(session) => setArchived(session, true)}
                onUnarchive={(session) => setArchived(session, false)}
              />
              {view.query.trim() !== '' && <ArchivedMatchesHint count={archivedMatches} onShowArchive={showArchive} />}
            </>
          )}
        </div>
      </>
    );
  };

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-bold tracking-tight focus:outline-none">{t('title')}</h1>
        <NewSessionMenu
          onCreate={() => void create.createEmpty()}
          onFromTemplate={() => setTemplatesOpen(true)}
          onImportFile={pickFile}
          onAiConnect={mcp.enabled ? () => setAiConnectOpen(true) : undefined}
          isCreating={create.isCreating}
        />
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void create.importFile(file);
        }}
      />

      <div className="mt-6 space-y-6">
        <LegacyImportBanner displayTitle={displayTitle} onImported={() => void list.reload()} />
        <div>{renderContent()}</div>
      </div>

      <RenameSessionDialog
        open={renaming !== null}
        onOpenChange={(open) => !open && setRenaming(null)}
        title={renaming ? titleOf(renaming) : ''}
        onRename={(title) => renaming && void list.rename(renaming.id, title)}
      />

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={confirm?.kind === 'leave' ? t('leave.title') : t('delete.title')}
        description={
          confirm?.kind === 'leave'
            ? t('leave.text', { title: titleOf(confirm.session), owner: confirm.session.owner.name })
            : confirm
              ? t(isSharedSomehow(confirm.session) ? 'delete.textShared' : 'delete.text', { title: titleOf(confirm.session) })
              : ''
        }
        confirmLabel={confirm?.kind === 'leave' ? t('leave.confirm') : t('delete.confirm')}
        cancelLabel={t('common.cancel')}
        destructive={confirm?.kind !== 'leave'}
        onConfirm={runConfirmed}
      />

      <TemplatePickerDialog
        open={templatesOpen}
        onOpenChange={setTemplatesOpen}
        onPick={create.createFromTemplate}
        isCreating={create.isCreating}
      />

      {AiConnectDialog && <AiConnectDialog open={aiConnectOpen} onOpenChange={setAiConnectOpen} />}

      {ShareDialog && sharedEntry && (
        <ShareDialog
          open={shareOpen}
          onOpenChange={handleShareOpenChange}
          sessionId={sharedEntry.id}
          title={titleOf(sharedEntry)}
          permission={sharedEntry.permission}
          owner={sharedEntry.owner}
          onSharingChanged={(state) => list.updateSharing(sharedEntry.id, state)}
          onLeft={() => list.forget(sharedEntry.id)}
          onTransferred={(session) => list.replace(toSummary(session))}
        />
      )}

      {isDraggingJson && <FileDropOverlay label={t('import.dropHint')} />}
    </div>
  );
}
