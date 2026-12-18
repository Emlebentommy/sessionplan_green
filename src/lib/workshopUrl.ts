/** @file workshopUrl — URL encoding/decoding for workshop data (LZ-string compressed hash). */
import { WorkshopData } from '@/types/workshop';
import { normalizeInboundPlan } from '@/lib/workshopUtils';
import { withoutAccountLinks } from '@/lib/people';
import { withoutUnassignedAccountPersons } from '@/lib/personAccounts';
import { PUBLIC_AUDIENCE, redactPlanFields } from '@/lib/plan-fields';
import LZString from 'lz-string';

/** LZ-string compression for URL encoding (v2 format). */
export const encodeWorkshopToUrl = (data: WorkshopData): string => {
  try {
    const json = JSON.stringify(data);
    const compressed = LZString.compressToEncodedURIComponent(json);
    return 'v2:' + compressed;
  } catch (error) {
    console.error('Failed to encode workshop:', error);
    return '';
  }
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const hasReadableItems = (items: unknown): boolean =>
  items == null ||
  (Array.isArray(items) && items.every((item) => isObject(item) && hasReadableItems(item.children)));

const hasReadableDays = (days: unknown): boolean => {
  if (days == null) return true;
  if (!Array.isArray(days)) return false;
  const ids = days.map((day) => (isObject(day) ? day.id : null));
  return (
    days.every((day) => isObject(day) && typeof day.id === 'string' && day.id !== '' && hasReadableItems(day.items)) &&
    new Set(ids).size === ids.length
  );
};

/**
 * Links are opened without the strict checks of a file import, so that a plan
 * saved in an odd but usable state stays reachable. Only a shape the planner
 * cannot render at all is refused, like any other undecodable link.
 */
const parseWorkshop = (json: string): WorkshopData => {
  const data: unknown = JSON.parse(json);
  if (!isObject(data) || !hasReadableItems(data.items) || !hasReadableDays(data.days)) {
    throw new Error('Unreadable plan structure');
  }
  return normalizeInboundPlan(data as unknown as WorkshopData);
};

export const decodeWorkshopFromUrl = (encoded: string): WorkshopData | null => {
  try {
    if (encoded.startsWith('v2:')) {
      const compressed = encoded.substring(3);
      const json = LZString.decompressFromEncodedURIComponent(compressed);
      if (!json) {
        throw new Error('Decompression failed');
      }
      return parseWorkshop(json);
    }

    // Legacy format (base64 + URI encoding) - for backwards compatibility
    console.warn('Loading workshop from legacy URL format. Consider resharing with new format.');
    const json = decodeURIComponent(atob(encoded));
    return parseWorkshop(json);
  } catch (error) {
    console.error('Failed to decode workshop:', error);
    return null;
  }
};

const safeDecode = (value: string): string => {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
};

/** The plan of a snapshot link's hash (`#data=…`); null without one or when it cannot be read. */
export const getWorkshopFromHash = (hash: string = window.location.hash): WorkshopData | null => {
  if (hash.startsWith('#data=')) {
    const encoded = hash.substring(6);
    // Some older links carry `v2%3A…` (and `%24` for `$`). The LZ alphabet
    // never contains `%`, so decoding is lossless for intact links.
    return decodeWorkshopFromUrl(encoded.startsWith('v2%3A') ? safeDecode(encoded) : encoded);
  }
  return null;
};


/** Query parameter selecting the day a multi-day plan opens with (`?day=2`). */
const DAY_URL_PARAM = 'day';

export const getDayParamFromUrl = (): string | null =>
  new URLSearchParams(window.location.search).get(DAY_URL_PARAM);

/**
 * Mirrors the active day into `?day=` without touching the hash, so copying
 * the address bar or reloading keeps the selected day.
 */
export const setDayParamInUrl = (value: string | null): void => {
  const url = new URL(window.location.href);
  if ((url.searchParams.get(DAY_URL_PARAM) ?? null) === value) return;
  if (value) url.searchParams.set(DAY_URL_PARAM, value);
  else url.searchParams.delete(DAY_URL_PARAM);
  window.history.replaceState(window.history.state, '', url.toString());
};

/** Appends `?day=` to a share URL while keeping its hash intact. */
export const withDayParam = (href: string, value: string | null): string => {
  const url = new URL(href);
  if (value) url.searchParams.set(DAY_URL_PARAM, value);
  else url.searchParams.delete(DAY_URL_PARAM);
  return url.toString();
};

/**
 * Snapshot link of a plan: `/snapshot#data=…`, carrying the whole plan in the
 * hash (which never reaches a server). `day` (`?day=`) opens a multi-day plan
 * on that day. Empty when the plan cannot be encoded. Snapshots are anonymous,
 * whoever builds them: links of persons to accounts (`persons[].userId`) and
 * restricted fields (`fields[].visibleTo`, with their values) are left out,
 * and so are persons with an account that are assigned nowhere and in no team
 * (like the public link: no list of everyone with access).
 */
export const buildSnapshotUrl = (data: WorkshopData, day: string | null = null): string => {
  const encoded = encodeWorkshopToUrl(withoutAccountLinks(withoutUnassignedAccountPersons(redactPlanFields(data, PUBLIC_AUDIENCE))));
  if (!encoded) return '';
  return withDayParam(`${window.location.origin}/snapshot#data=${encoded}`, day);
};
