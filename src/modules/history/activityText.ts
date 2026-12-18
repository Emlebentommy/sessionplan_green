/**
 * activityText — the sentences of the activity log and of a restore's
 * „Was sich ändert“, from the server's structured changes (pure).
 *
 * The server records a closed vocabulary (docs/API.md, "Änderungen"); every
 * sentence is one translation key, filled in with plain values. User values
 * (titles, names) only ever become text: they go through `t()` interpolation
 * (i18next does not nest or re-interpolate inserted values) and are rendered
 * as text nodes – never through `<Trans>`, which would parse markup in them.
 * The arrow of "from → to" is a private-use token in the text, which the
 * renderer swaps for an arrow with a spoken alternative; the token is
 * stripped from user values first. Unknown types read „Etwas geändert“.
 */
import type { ActivityChange, ActivityDayRef, KnownActivityChange, SharePermission, VersionRef } from '@/lib/api/types';
import { formatDuration } from '@/lib/workshopStorage';
import { plainValue, safeT, versionTitleLabel, type HistoryT } from './historyFormat';

/** Stands for the arrow in a described change; see the module comment. */
export const ARROW_TOKEN = '\uE000';

/** What a change line points to in the plan, if anything. */
export type ChangeTarget =
  | { kind: 'item'; itemId: string }
  | { kind: 'day'; dayId: string }
  | { kind: 'version'; versionId: number }
  | null;

export interface ChangeLine {
  /** The sentence; may contain {@link ARROW_TOKEN}. */
  text: string;
  target: ChangeTarget;
  /** The day it happened on (several days only), as a chip after the sentence. */
  day: string | null;
}

export interface DescribeContext {
  /**
   * Translates `history` keys, and `common:`/`fields:` prefixed keys (day
   * labels, units, field types): `useTranslation(['history', 'common', 'fields']).t`.
   */
  t: HistoryT;
  /** Date locale (`de-DE`, `en-GB`). */
  locale: string;
}

/** A user value as text: never the arrow token or another private-use mark. */
const clean = (value: unknown): string => (typeof value === 'string' ? plainValue(value) : '');
const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

const titleOf = (value: unknown, t: HistoryT): string => {
  const title = clean(value).trim();
  return title === '' ? t('change.untitled') : title;
};

const dayLabel = (day: ActivityDayRef | null | undefined, t: HistoryT): string | null => {
  if (!day || typeof day !== 'object') return null;
  const title = clean(day.title).trim();
  if (title) return title;
  return num(day.index) !== null ? t('common:days.label', { index: day.index }) : null;
};

const units = (t: HistoryT): Parameters<typeof formatDuration>[1] =>
  (key, options) => t(`common:${key}`, options);

const minutes = (value: number | null, t: HistoryT): string =>
  value === null ? t('change.none') : formatDuration(Math.max(0, Math.round(value)), units(t));

const names = (list: unknown, locale: string): string => {
  const values = Array.isArray(list) ? list.map((entry) => clean(entry).trim()).filter(Boolean) : [];
  // Intl.ListFormat (ES2021) joins as „Anna und Ben“ / "Anna and Ben".
  const { ListFormat } = Intl as unknown as { ListFormat?: new (locale: string, options: { type: 'conjunction' }) => { format(list: string[]): string } };
  try {
    return ListFormat ? new ListFormat(locale, { type: 'conjunction' }).format(values) : values.join(', ');
  } catch {
    return values.join(', ');
  }
};

const formatDate = (value: string | null, locale: string): string | null => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return value ? clean(value) : null;
  const [year, month, day] = value.split('-').map(Number);
  return new Date(year, month - 1, day).toLocaleDateString(locale, { dateStyle: 'medium' });
};

const accountName = (value: unknown, t: HistoryT): string => {
  const name = clean(value).trim();
  return name === '' ? t('change.deletedAccountName') : name;
};

const permissionLabel = (value: unknown, t: HistoryT): string =>
  t(value === 'edit' ? 'change.share.permission.edit' : 'change.share.permission.view');

const itemKind = (value: unknown): 'block' | 'group' | 'breakout' =>
  value === 'group' || value === 'breakout' ? value : 'block';

const versionTarget = (version: VersionRef | undefined): ChangeTarget =>
  version && typeof version.id === 'number' ? { kind: 'version', versionId: version.id } : null;

/** "from → to" of a nullable time, date or text: set, changed or removed. */
const fromTo = (
  from: string | null,
  to: string | null,
  keys: { set: string; changed: string; removed: string },
  values: Record<string, unknown>,
  t: HistoryT,
): string => {
  if (to === null) return t(keys.removed, values);
  if (from === null) return t(keys.set, { ...values, to });
  return t(keys.changed, { ...values, from, to, arrow: ARROW_TOKEN });
};

/**
 * The line(s) of one change. Most changes are one line; `item.persons` with
 * people added and removed are two. `itemExists`, `dayExists` and
 * `versionExists` decide whether a line points somewhere (null target otherwise).
 */
export const describeChange = (
  raw: ActivityChange,
  { t: rawT, locale }: DescribeContext,
  exists: {
    item?: (itemId: string) => boolean;
    day?: (dayId: string) => boolean;
    version?: (versionId: number) => boolean;
  } = {},
): ChangeLine[] => {
  const change = raw as KnownActivityChange & Record<string, unknown>;
  // User values (titles, names) go in as opaque marks: i18next never reads them.
  const t = safeT(rawT);
  const line = (text: string, target: ChangeTarget = null, day: ActivityDayRef | null | undefined = null): ChangeLine => {
    let checked = target;
    if (target?.kind === 'item' && !exists.item?.(target.itemId)) checked = null;
    if (target?.kind === 'day' && !exists.day?.(target.dayId)) checked = null;
    if (target?.kind === 'version' && !exists.version?.(target.versionId)) checked = null;
    return { text, target: checked, day: dayLabel(day, t) };
  };
  const item = (): ChangeTarget => (typeof change.itemId === 'string' ? { kind: 'item', itemId: change.itemId } : null);
  const title = () => titleOf(change.title, t);
  const arrow = { arrow: ARROW_TOKEN };

  switch (change.type) {
    // ── Items ──
    case 'item.added': {
      const kind = itemKind(change.itemType);
      const parent = clean(change.parentTitle).trim();
      return [line(
        parent ? t(`change.item.addedIn.${kind}`, { title: title(), parent }) : t(`change.item.added.${kind}`, { title: title() }),
        item(),
        change.day,
      )];
    }
    case 'item.removed':
      // It may be back (undo, a restore): then it can still be shown.
      return [line(t(`change.item.removed.${itemKind(change.itemType)}`, { title: title() }), item(), change.day)];
    case 'item.moved': {
      const toParent = clean(change.toParentTitle).trim();
      const fromParent = clean(change.fromParentTitle).trim();
      const toDay = dayLabel(change.toDay, t);
      const room = num(change.toRoom);
      // Day, target parent and room combine; a room change inside the same breakout names the room only.
      if (toDay) {
        if (toParent && room !== null) return [line(t('change.item.movedToDayIntoRoom', { title: title(), day: toDay, parent: toParent, room }), item())];
        if (toParent) return [line(t('change.item.movedToDayInto', { title: title(), day: toDay, parent: toParent }), item())];
        if (room !== null) return [line(t('change.item.movedToDayRoom', { title: title(), day: toDay, room }), item())];
        return [line(t('change.item.movedToDay', { title: title(), day: toDay }), item())];
      }
      if (room !== null) {
        if (toParent && toParent !== fromParent) return [line(t('change.item.movedIntoRoom', { title: title(), parent: toParent, room }), item())];
        return [line(t('change.item.movedToRoom', { title: title(), room }), item())];
      }
      if (toParent) return [line(t('change.item.movedInto', { title: title(), parent: toParent }), item())];
      if (fromParent) return [line(t('change.item.movedOut', { title: title(), parent: fromParent }), item())];
      return [line(t('change.item.reordered', { title: title() }), item())];
    }
    case 'item.reordered':
      return [line(t('change.item.reordered', { title: title() }), item())];
    case 'item.title':
      return [line(t('change.item.renamed', { from: titleOf(change.from, t), to: titleOf(change.to, t) }), item())];
    case 'item.duration': {
      const from = num(change.from);
      const to = num(change.to);
      const short = from !== null && to !== null && from < 60 && to < 60;
      return [line(
        short
          ? t('change.item.duration', { title: title(), from, to, ...arrow })
          : t('change.item.durationLong', { title: title(), from: minutes(from, t), to: minutes(to, t), ...arrow }),
        item(),
      )];
    }
    case 'item.category':
      return [line(t('change.item.category', {
        title: title(),
        from: clean(change.from).trim() || t('change.none'),
        to: clean(change.to).trim() || t('change.none'),
        ...arrow,
      }), item())];
    case 'item.startTime':
      return [line(fromTo(str(change.from), str(change.to), {
        set: 'change.item.startTimeSet', changed: 'change.item.startTimeChanged', removed: 'change.item.startTimeRemoved',
      }, { title: title() }, t), item())];
    case 'item.notes':
    case 'item.material':
    case 'item.color':
    case 'item.roomNames':
    case 'item.roomPersons':
    case 'item.other': {
      const key = change.type.slice('item.'.length);
      return [line(t(`change.item.${key}`, { title: title() }), item())];
    }
    case 'item.persons': {
      const lines: ChangeLine[] = [];
      const added = names(change.added, locale);
      const removed = names(change.removed, locale);
      if (added) lines.push(line(t('change.item.personsAdded', { names: added, title: title() }), item()));
      if (removed) lines.push(line(t('change.item.personsRemoved', { names: removed, title: title() }), item()));
      return lines.length > 0 ? lines : [line(t('change.item.other', { title: title() }), item())];
    }
    case 'item.rooms':
      return [line(t('change.item.rooms', { title: title(), from: num(change.from) ?? '?', to: num(change.to) ?? '?', ...arrow }), item())];
    case 'item.sameInAllRooms':
      return [line(t(change.to ? 'change.item.sameInAllRoomsOn' : 'change.item.sameInAllRoomsOff', { title: title() }), item())];
    case 'item.durationLocked':
      return [line(t(change.to ? 'change.item.durationLockedOn' : 'change.item.durationLockedOff', { title: title() }), item())];
    case 'item.type':
      return [line(t(`change.item.type.${itemKind(change.to)}`, { title: title() }), item())];
    case 'item.field': {
      const key = change.change === 'set' ? 'fieldSet' : change.change === 'cleared' ? 'fieldCleared' : 'fieldChanged';
      return [line(t(`change.item.${key}`, { field: titleOf(change.field, t), title: title() }), item())];
    }

    // ── Session and days ──
    case 'session.title':
      return [line(t('change.session.title', { from: titleOf(change.from, t), to: titleOf(change.to, t), ...arrow }))];
    case 'session.description':
      return [line(t('change.session.description'), null, change.day)];
    case 'session.date':
      return [line(fromTo(formatDate(str(change.from), locale), formatDate(str(change.to), locale), {
        set: 'change.session.dateSet', changed: 'change.session.dateChanged', removed: 'change.session.dateRemoved',
      }, {}, t), null, change.day)];
    case 'session.startTime':
      return [line(fromTo(str(change.from) && clean(change.from), str(change.to) && clean(change.to), {
        set: 'change.session.startTimeSet', changed: 'change.session.startTimeChanged', removed: 'change.session.startTimeRemoved',
      }, {}, t), null, change.day)];
    case 'session.targetDuration': {
      const from = num(change.from);
      const to = num(change.to);
      return [line(fromTo(from === null ? null : minutes(from, t), to === null ? null : minutes(to, t), {
        set: 'change.session.targetSet', changed: 'change.session.targetChanged', removed: 'change.session.targetRemoved',
      }, {}, t), null, change.day)];
    }
    case 'session.other':
    case 'session.created':
    case 'session.copied':
    case 'session.imported':
      return [line(t(`change.session.${change.type.slice('session.'.length)}`))];
    case 'day.added':
    case 'day.removed':
    case 'day.moved': {
      const label = dayLabel(change.day, t) ?? t('change.untitled');
      const key = change.type.slice('day.'.length);
      const target: ChangeTarget = change.type !== 'day.removed' && change.day && typeof change.day.id === 'string'
        ? { kind: 'day', dayId: change.day.id }
        : null;
      return [line(t(`change.day.${key}`, { day: label }), target)];
    }
    case 'day.renamed':
      return [line(t('change.day.renamed', { from: titleOf(change.from, t), to: titleOf(change.to, t) }))];

    // ── Plan-wide lists ──
    case 'category.added':
    case 'category.removed':
    case 'category.color':
      return [line(t(`change.category.${change.type.slice('category.'.length)}`, { name: titleOf(change.name, t) }))];
    case 'category.renamed':
    case 'person.renamed':
    case 'team.renamed':
    case 'field.renamed': {
      const group = change.type.slice(0, change.type.indexOf('.'));
      return [line(t(`change.${group}.renamed`, { from: titleOf(change.from, t), to: titleOf(change.to, t) }))];
    }
    case 'category.defaultDuration':
      return [line(t('change.category.defaultDuration', {
        name: titleOf(change.name, t), from: minutes(num(change.from), t), to: minutes(num(change.to), t), ...arrow,
      }))];
    case 'person.added':
    case 'person.removed':
      // `auto`: the server added or removed it because the account gained or lost access.
      return [line(t(`change.person.${change.type.slice('person.'.length)}${change.auto === true ? 'Auto' : ''}`, { name: titleOf(change.name, t) }))];
    case 'person.color':
    case 'person.unlinked':
      return [line(t(`change.person.${change.type.slice('person.'.length)}`, { name: titleOf(change.name, t) }))];
    case 'person.merged': {
      const account = clean(change.account).trim();
      const name = titleOf(change.name, t);
      const sentence = account
        ? t('change.person.merged', { name, account })
        : t('change.person.mergedUnknown', { name });
      // Names of absorbed persons that differ from the survivor's.
      const others = [...new Set((Array.isArray(change.from) ? change.from : []).map((from) => clean(from).trim()))]
        .filter((from) => from !== '' && from !== clean(change.name).trim());
      return [line(others.length > 0 ? `${sentence}${t('change.person.mergedFrom', { from: others.join(', ') })}` : sentence)];
    }
    case 'person.team': {
      const to = clean(change.to).trim();
      const from = clean(change.from).trim();
      if (to) return [line(t('change.person.teamJoined', { name: titleOf(change.name, t), team: to }))];
      return [line(t('change.person.teamLeft', { name: titleOf(change.name, t), team: from || t('change.none') }))];
    }
    case 'person.linked': {
      const account = clean(change.account).trim();
      return [line(account
        ? t('change.person.linked', { name: titleOf(change.name, t), account })
        : t('change.person.linkedUnknown', { name: titleOf(change.name, t) }))];
    }
    case 'team.added':
    case 'team.removed':
    case 'team.color':
      return [line(t(`change.team.${change.type.slice('team.'.length)}`, { name: titleOf(change.name, t) }))];
    case 'field.added':
    case 'field.removed':
    case 'field.width':
    case 'field.visibility':
    case 'field.moved':
      return [line(t(`change.field.${change.type.slice('field.'.length)}`, { name: titleOf(change.name, t) }))];
    case 'field.type': {
      // The one-line type "text" (entries from before wave 6) reads as „Text“ like longtext today.
      const type = ['link', 'file'].includes(String(change.to)) ? String(change.to) : 'longtext';
      return [line(t('change.field.type', { name: titleOf(change.name, t), fieldType: t(`fields:types.${type}`) }))];
    }
    case 'builtin.material':
      return [line(t(change.to ? 'change.builtin.materialOn' : 'change.builtin.materialOff'))];
    case 'builtin.converted':
      return [line(t(change.to === 'notes' ? 'change.builtin.convertedToNotes' : 'change.builtin.converted'))];
    case 'builtin.width':
      return [line(t(change.field === 'material' ? 'change.builtin.materialWidth' : 'change.builtin.notesWidth'))];
    case 'layout.wide':
      return [line(t(change.to ? 'change.layout.wideOn' : 'change.layout.wideOff'))];
    case 'edit.bulk':
      return [line(t('change.edit.bulk', { from: num(change.itemsFrom) ?? '?', to: num(change.itemsTo) ?? '?', ...arrow }))];

    // ── Sharing ──
    case 'share.added':
      return [line(t('change.share.added', { name: accountName(change.name, t), permission: permissionLabel(change.permission, t) }))];
    case 'share.changed':
      return [line(t('change.share.changed', {
        name: accountName(change.name, t),
        from: permissionLabel(change.from as SharePermission, t),
        to: permissionLabel(change.to as SharePermission, t),
        ...arrow,
      }))];
    case 'share.removed':
      return [line(t('change.share.removed', { name: accountName(change.name, t) }))];
    case 'owner.transferred':
      return [line(t(change.reason === 'user_deleted' ? 'change.share.transferredDeleted' : 'change.share.transferred', {
        name: accountName(change.name, t),
      }))];
    case 'share.left':
      return [line(t('change.share.left'))];
    case 'share.joined':
      return [line(t('change.share.joined'))];
    case 'link.public':
    case 'link.agenda':
    case 'link.edit': {
      const action = change.action === 'disabled' || change.action === 'renewed' ? change.action : 'enabled';
      return [line(t(`change.link.${change.type.slice('link.'.length)}.${action}`))];
    }

    // ── Live Mode ──
    case 'live.started':
    case 'live.stopped':
      return [line(t(`change.live.${change.type.slice('live.'.length)}`), null, change.day)];
    case 'live.step': {
      const stepTitle = clean(change.title).trim();
      const how = change.how === 'next' || change.how === 'previous' ? change.how : 'jump';
      const target: ChangeTarget = typeof change.itemId === 'string' ? { kind: 'item', itemId: change.itemId } : null;
      return [line(stepTitle ? t(`change.live.${how}`, { title: stepTitle }) : t('change.live.stepUnknown'), target)];
    }
    case 'live.paused':
    case 'live.resumed':
      return [line(t(`change.live.${change.type.slice('live.'.length)}`))];
    case 'live.extended': {
      const ms = num(change.ms) ?? 0;
      const duration = minutes(Math.max(1, Math.round(Math.abs(ms) / 60_000)), t);
      return [line(t(ms < 0 ? 'change.live.shortened' : 'change.live.extended', { duration }))];
    }
    case 'live.autoAdvance':
      return [line(t(change.to ? 'change.live.autoAdvanceOn' : 'change.live.autoAdvanceOff'))];

    // ── Versions ──
    case 'version.created': {
      const name = clean(change.version?.name).trim();
      return [line(name ? t('change.version.createdNamed', { name }) : t('change.version.created'), versionTarget(change.version))];
    }
    case 'version.restored':
    case 'version.deleted':
    case 'version.kept': {
      const label = versionTitleLabel(change.version && { ...change.version, name: clean(change.version.name) || null }, locale, t);
      const target = change.type === 'version.deleted' ? null : versionTarget(change.version);
      return [line(t(`change.version.${change.type.slice('version.'.length)}`, { label }), target)];
    }
    case 'version.renamed': {
      const from = clean(change.from).trim();
      const to = clean(change.to).trim();
      const target = versionTarget(change.version);
      if (from && to) return [line(t('change.version.renamed', { from, to }), target)];
      if (to) {
        const label = versionTitleLabel(change.version && { ...change.version, name: null }, locale, t);
        return [line(t('change.version.named', { label, to }), target)];
      }
      return [line(t('change.version.nameRemoved', { from: from || t('change.untitled') }), target)];
    }
    default:
      return [line(t('change.unknown'))];
  }
};

/** The text with the arrow token read as plain words (for accessible names and tooltips). */
export const spokenText = (text: string, arrowWord: string): string => text.split(ARROW_TOKEN).join(arrowWord);
