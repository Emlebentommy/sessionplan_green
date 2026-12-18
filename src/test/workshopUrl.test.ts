import { describe, it, expect, beforeEach } from 'vitest';
import {
  encodeWorkshopToUrl,
  decodeWorkshopFromUrl,
  getWorkshopFromHash,
  buildSnapshotUrl,
} from '@/lib/workshopUrl';
import { hasAnyItems } from '@/lib/workshop-days';
import { makeWorkshop } from './test-helpers';

describe('encodeWorkshopToUrl / decodeWorkshopFromUrl roundtrip', () => {
  it('encodes and decodes a workshop losslessly', () => {
    const data = makeWorkshop({
      items: [
        {
          id: 'b1',
          type: 'block',
          blockTypeId: 'input',
          title: 'Welcome',
          duration: 10,
          notes: '*hello* world',
        },
        {
          id: 'g1',
          type: 'group',
          blockTypeId: null,
          title: 'Group A',
          duration: 25,
          notes: '',
          durationLocked: false,
          children: [
            {
              id: 'b2',
              type: 'block',
              blockTypeId: null,
              title: 'Nested',
              duration: 25,
              notes: '',
            },
          ],
        },
      ],
    });
    const encoded = encodeWorkshopToUrl(data);
    expect(encoded.startsWith('v2:')).toBe(true);

    const decoded = decodeWorkshopFromUrl(encoded);
    expect(decoded).toEqual(data);
  });

  it('keeps teams, memberships and container colours', () => {
    const data = makeWorkshop({
      teams: [{ id: 'tech', name: 'Technik', color: '#0891B2' }],
      persons: [
        { id: 'p1', name: 'Ada', color: '#123456', teamId: 'tech' },
        { id: 'p2', name: 'Bo', color: '#654321' },
      ],
      items: [
        {
          id: 'g1',
          type: 'group',
          blockTypeId: null,
          title: 'TOP 1',
          duration: 0,
          notes: '',
          color: '#16A34A',
          personIds: ['p1'],
          children: [],
        },
      ],
    });
    expect(decodeWorkshopFromUrl(encodeWorkshopToUrl(data))).toEqual(data);
  });

  it('decodes a legacy base64 URL-encoded string', () => {
    const data = makeWorkshop({ items: [] });
    const json = JSON.stringify(data);
    const legacy = btoa(encodeURIComponent(json));
    // Strip any trailing = padding since the legacy branch uses raw atob + decodeURIComponent.
    const decoded = decodeWorkshopFromUrl(legacy);
    expect(decoded).toEqual(data);
  });

  it('returns null when the encoded value is corrupt', () => {
    expect(decodeWorkshopFromUrl('v2:!!not-base64-encoded-payload!!')).toBeNull();
  });

  it.each([
    ['days of the wrong type', { days: 'xy' }],
    ['empty day entries', { days: [null, null] }],
    ['days without an ID', { days: [{}, {}] }],
    ['duplicate day IDs', { days: [{ id: 'a' }, { id: 'a' }] }],
    ['day items of the wrong type', { days: [{ id: 'a' }, { id: 'b', items: 'x' }] }],
    ['an empty item in a later day', { days: [{ id: 'a' }, { id: 'b', items: [null] }] }],
    ['an empty nested item', { days: [{ id: 'a' }, { id: 'b', items: [{ id: 'c', children: [null] }] }] }],
    ['an empty item in the first day', { items: [null] }],
  ])('refuses a plan with %s', (_name, overrides) => {
    const encoded = encodeWorkshopToUrl({ ...makeWorkshop({ items: [] }), ...overrides } as never);
    expect(decodeWorkshopFromUrl(encoded)).toBeNull();
  });

  it('keeps a plan whose optional fields are missing or empty', () => {
    const data = { ...makeWorkshop({ items: [] }), days: [{ id: 'a' }, { id: 'b', items: null }] };
    expect(decodeWorkshopFromUrl(encodeWorkshopToUrl(data as never))).toEqual(data);
  });

  it('returns an empty string when encoding fails', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const result = encodeWorkshopToUrl(circular as never);
    expect(result).toBe('');
  });
});

describe('getWorkshopFromHash', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', window.location.pathname);
  });

  it('returns null when the hash is empty', () => {
    expect(getWorkshopFromHash()).toBeNull();
  });

  it('returns null when the hash is not a #data= hash', () => {
    window.history.replaceState(null, '', `${window.location.pathname}#something-else`);
    expect(getWorkshopFromHash()).toBeNull();
  });

  it('decodes a #data=v2:... hash, from the address bar or as given', () => {
    const data = makeWorkshop();
    const encoded = encodeWorkshopToUrl(data);
    window.history.replaceState(null, '', `${window.location.pathname}#data=${encoded}`);
    expect(getWorkshopFromHash()).toEqual(data);
    window.history.replaceState(null, '', window.location.pathname);
    expect(getWorkshopFromHash(`#data=${encoded}`)).toEqual(data);
  });

  it('returns null for a damaged plan', () => {
    const encoded = encodeWorkshopToUrl(makeWorkshop());
    const damaged = encoded.slice(0, 40) + 'X' + encoded.slice(41);
    expect(getWorkshopFromHash(`#data=${damaged}`)).toBeNull();
  });
});

describe('buildSnapshotUrl', () => {
  it('points to /snapshot on this origin, carrying the plan in the hash', () => {
    const data = makeWorkshop({ version: 'Ä $ + : test' });
    const url = new URL(buildSnapshotUrl(data));
    expect(url.origin).toBe(window.location.origin);
    expect(url.pathname).toBe('/snapshot');
    expect(url.search).toBe('');
    expect(getWorkshopFromHash(url.hash)).toEqual(data);
  });

  it('leaves out the links of persons to accounts (snapshots are anonymous)', () => {
    const data = makeWorkshop({
      persons: [
        { id: 'p1', name: 'Ada', color: '#123456', userId: 4, teamId: 't' },
        { id: 'p2', name: 'Bo', color: '#654321' },
      ],
    });
    const decoded = getWorkshopFromHash(new URL(buildSnapshotUrl(data)).hash);
    expect(decoded?.persons).toEqual([
      { id: 'p1', name: 'Ada', color: '#123456', teamId: 't' },
      { id: 'p2', name: 'Bo', color: '#654321' },
    ]);
    expect(data.persons[0].userId).toBe(4);
  });

  it('keeps „Breite Ansicht“ (layout.wide), so the snapshot looks like the session', () => {
    const data = makeWorkshop({ layout: { wide: true } });
    const decoded = getWorkshopFromHash(new URL(buildSnapshotUrl(data)).hash);
    expect(decoded?.layout).toEqual({ wide: true });
  });

  it('opens a multi-day plan on the given day, keeping the hash byte for byte', () => {
    const data = makeWorkshop();
    const url = buildSnapshotUrl(data, '2');
    expect(new URL(url).searchParams.get('day')).toBe('2');
    expect(url.endsWith(`#data=${encodeWorkshopToUrl(data)}`)).toBe(true);
  });
});

describe('hasAnyItems', () => {
  it('returns false for null / undefined', () => {
    expect(hasAnyItems(null)).toBe(false);
    expect(hasAnyItems(undefined)).toBe(false);
  });
  it('returns false when items is empty', () => {
    expect(hasAnyItems(makeWorkshop())).toBe(false);
  });
  it('returns true when items is non-empty', () => {
    expect(
      hasAnyItems(
        makeWorkshop({
          items: [
            {
              id: 'x',
              type: 'block',
              blockTypeId: null,
              title: 'X',
              duration: 1,
              notes: '',
            },
          ],
        }),
      ),
    ).toBe(true);
  });
  it('returns false when items is not an array', () => {
    expect(hasAnyItems({ ...makeWorkshop(), items: undefined as never })).toBe(false);
  });
});

describe('getWorkshopFromHash with a percent-encoded colon', () => {
  it('opens links copied with v2%3A', () => {
    const data = makeWorkshop({ version: 'Ä $ + : test' });
    const broken = encodeWorkshopToUrl(data).replace(':', '%3A').replace(/\$/g, '%24');
    window.history.replaceState(null, '', `${window.location.pathname}#data=${broken}`);
    expect(getWorkshopFromHash()).toEqual(data);
    window.history.replaceState(null, '', window.location.pathname);
  });
});

describe('snapshot links from before wave 6', () => {
  it('show the material as the own field „Material“ and the one-line type as text', () => {
    const legacy = {
      ...makeWorkshop(),
      builtinFields: { material: { enabled: true } },
      fields: [{ id: 'f1', name: 'Raum', type: 'text' }],
      items: [{ id: 'b1', type: 'block', blockTypeId: null, title: 'Wahl', duration: 10, notes: '', material: 'Stimmzettel, Urne' }],
    };
    const decoded = decodeWorkshopFromUrl(encodeWorkshopToUrl(legacy as never))!;
    expect(decoded.items[0]).not.toHaveProperty('material');
    expect(decoded.items[0].fieldValues).toEqual({ 'material-field': 'Stimmzettel, Urne' });
    expect(decoded.fields).toEqual([
      { id: 'f1', name: 'Raum', type: 'longtext', width: 'half' },
      { id: 'material-field', name: 'Material', type: 'longtext', width: 'half' },
    ]);
    expect(decoded.builtinFields).toEqual({ notes: { width: 'half' } });
  });
});
