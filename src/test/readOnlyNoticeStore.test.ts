/**
 * readOnlyNoticeStore — which read-only notices were collapsed on this device:
 * keys per link (tokens hashed), at most 200, robust against broken storage.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { hashString } from '@/lib/hash';
import {
  isNoticeSeen,
  markNoticeSeen,
  noticeKeyOf,
  READ_ONLY_NOTICE_MAX_ENTRIES,
  READ_ONLY_NOTICE_STORAGE_KEY,
  tokenNoticeKey,
} from '@/lib/readOnlyNoticeStore';
import { makeBlock, makeWorkshop } from './test-helpers';

afterEach(() => {
  vi.restoreAllMocks();
});

const stored = () => JSON.parse(localStorage.getItem(READ_ONLY_NOTICE_STORAGE_KEY) ?? 'null');

describe('noticeKeyOf', () => {
  it('names a session by its id', () => {
    expect(noticeKeyOf({ kind: 'session', id: 'abc123' })).toBe('s:abc123');
  });

  it('keeps the public token out of the key', () => {
    const key = noticeKeyOf({ kind: 'public', token: 'secret-public-token' });
    expect(key).toMatch(/^p:[0-9a-z]+$/);
    expect(key).not.toContain('secret-public-token');
    expect(key).toBe(tokenNoticeKey('p', 'secret-public-token'));
    expect(noticeKeyOf({ kind: 'public', token: 'other-token' })).not.toBe(key);
  });

  it('gives a snapshot a key from its plan: the same plan the same key', () => {
    const plan = makeWorkshop({ items: [makeBlock({ id: 'a', title: 'Intro' })] });
    // A copy, not a second makeWorkshop(): that could get another lastModified millisecond.
    const same = structuredClone(plan);
    const other = { ...structuredClone(plan), items: [makeBlock({ id: 'a', title: 'Outro' })] };
    const key = noticeKeyOf({ kind: 'snapshot', data: plan });

    expect(key).toMatch(/^snap:/);
    expect(noticeKeyOf({ kind: 'snapshot', data: same })).toBe(key);
    expect(noticeKeyOf({ kind: 'snapshot', data: other })).not.toBe(key);
  });

  it('tokenNoticeKey separates link kinds by their prefix', () => {
    expect(tokenNoticeKey('a', 'tok')).toBe(`a:${hashString('tok')}`);
    expect(tokenNoticeKey('a', 'tok')).not.toBe(tokenNoticeKey('p', 'tok'));
  });
});

describe('markNoticeSeen / isNoticeSeen', () => {
  it('round-trips in one versioned entry', () => {
    expect(isNoticeSeen('s:1')).toBe(false);
    markNoticeSeen('s:1', 1000);
    expect(isNoticeSeen('s:1')).toBe(true);
    expect(isNoticeSeen('s:2')).toBe(false);
    expect(stored()).toEqual({ v: 1, seen: { 's:1': 1000 } });
  });

  it.each([
    ['broken JSON', '{nope'],
    ['another version', JSON.stringify({ v: 2, seen: { 's:1': 1 } })],
    ['a wrong shape', JSON.stringify({ v: 1, seen: ['s:1'] })],
  ])('reads %s as empty and recovers on the next write', (_name, raw) => {
    localStorage.setItem(READ_ONLY_NOTICE_STORAGE_KEY, raw);
    expect(isNoticeSeen('s:1')).toBe(false);
    markNoticeSeen('s:3', 5);
    expect(stored()).toEqual({ v: 1, seen: { 's:3': 5 } });
  });

  it('drops entries without a valid time', () => {
    localStorage.setItem(READ_ONLY_NOTICE_STORAGE_KEY, JSON.stringify({ v: 1, seen: { 's:ok': 1, 's:bad': 'x' } }));
    expect(isNoticeSeen('s:ok')).toBe(true);
    expect(isNoticeSeen('s:bad')).toBe(false);
  });

  it('keeps the newest 200: the 201st evicts the oldest', () => {
    for (let index = 0; index < READ_ONLY_NOTICE_MAX_ENTRIES; index += 1) markNoticeSeen(`s:${index}`, 1000 + index);
    expect(Object.keys(stored().seen)).toHaveLength(READ_ONLY_NOTICE_MAX_ENTRIES);

    markNoticeSeen('s:new', 5000);
    expect(Object.keys(stored().seen)).toHaveLength(READ_ONLY_NOTICE_MAX_ENTRIES);
    expect(isNoticeSeen('s:0')).toBe(false);
    expect(isNoticeSeen('s:1')).toBe(true);
    expect(isNoticeSeen('s:new')).toBe(true);
  });

  it('a renewed entry counts as new', () => {
    for (let index = 0; index < READ_ONLY_NOTICE_MAX_ENTRIES; index += 1) markNoticeSeen(`s:${index}`, 1000 + index);
    markNoticeSeen('s:0', 9000);
    markNoticeSeen('s:new', 9001);
    expect(isNoticeSeen('s:0')).toBe(true);
    expect(isNoticeSeen('s:1')).toBe(false);
  });

  it('never throws when storage does', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('QuotaExceededError'); });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('SecurityError'); });
    expect(() => markNoticeSeen('s:1')).not.toThrow();
    expect(isNoticeSeen('s:1')).toBe(false);
  });
});
