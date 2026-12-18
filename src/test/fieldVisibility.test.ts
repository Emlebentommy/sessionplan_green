/**
 * Field visibility (`fields[].visibleTo`) in src/lib/plan-fields.ts: the TS
 * mirror of api/_lib/field_visibility.php used for the owner's controls, the
 * lock badges, the hints before an edit the server would refuse, the fake API
 * and snapshot links.
 */
import { describe, expect, it } from 'vitest';
import {
  PUBLIC_AUDIENCE,
  addField,
  audienceForUser,
  canAddField,
  countHiddenFields,
  createPlanField,
  fieldAudienceNames,
  fieldReaderAccounts,
  hasRestrictedFields,
  isFieldVisibleTo,
  isRestrictedField,
  normalizeFieldVisibility,
  redactPlanFields,
  removeField,
  sameFieldVisibility,
  sanitizePlanFields,
  updateField,
  visibilityViolation,
} from '@/lib/plan-fields';
import { buildSnapshotUrl, decodeWorkshopFromUrl } from '@/lib/workshopUrl';
import { failureReasonForError } from '@/lib/workshopServer';
import { ApiError } from '@/lib/api/client';
import type { PlanField, WorkshopData } from '@/types/workshop';
import { makeBlock, makeGroup, makeWorkshop } from './test-helpers';

const OWNER = 1;
const ANNA = 2; // p-anna, team Technik
const BEN = 3; // p-ben, no team
const CARL = 4; // not linked

const sample = (): WorkshopData => makeWorkshop({
  persons: [
    { id: 'p-anna', name: 'Anna', color: '#111111', teamId: 't-tech', userId: ANNA },
    { id: 'p-ben', name: 'Ben', color: '#222222', userId: BEN },
    { id: 'p-cleo', name: 'Cleo', color: '#333333', teamId: 't-tech' },
  ],
  teams: [{ id: 't-tech', name: 'Technik', color: '#0891B2' }],
  fields: [
    { id: 'f-pub', name: 'Raum', type: 'longtext' },
    { id: 'f-tech', name: 'Regie', type: 'longtext', visibleTo: { teamIds: ['t-tech'] } },
    { id: 'f-ben', name: 'Ben', type: 'longtext', visibleTo: { personIds: ['p-ben'] } },
    { id: 'f-owner', name: 'Nur ich', type: 'longtext', visibleTo: {} },
  ],
  items: [
    makeBlock({ id: 'a', fieldValues: { 'f-pub': 'Saal 1', 'f-tech': 'GEHEIM-a', 'f-ben': 'GEHEIM-ben', 'f-owner': 'GEHEIM-owner', orphan: 'GEHEIM-x' } }),
    makeGroup([makeBlock({ id: 'g1', fieldValues: { 'f-tech': 'GEHEIM-g1' } })], { id: 'g' }),
  ],
  days: [
    { id: 'd1', title: 'Tag 1' },
    { id: 'd2', title: 'Tag 2', items: [makeBlock({ id: 'b', fieldValues: { 'f-pub': 'Saal 2', 'f-ben': 'GEHEIM-b' } })] },
  ],
} as Partial<WorkshopData>);

const field = (data: WorkshopData, id: string) => data.fields!.find((f) => f.id === id)!;
const ids = (data: WorkshopData) => (data.fields ?? []).map((f) => f.id);

describe('who may read a field', () => {
  it('treats fields without visibleTo as visible to everyone, {} and empty lists as owner-only', () => {
    expect(isFieldVisibleTo({ visibleTo: undefined }, PUBLIC_AUDIENCE)).toBe(true);
    const anna = audienceForUser(sample(), ANNA);
    for (const visibleTo of [{}, { personIds: [] }, { personIds: [], teamIds: [] }]) {
      expect(isFieldVisibleTo({ visibleTo }, anna)).toBe(false);
    }
  });

  it('matches listed persons and teams through the linked account', () => {
    const data = sample();
    expect(isFieldVisibleTo(field(data, 'f-tech'), audienceForUser(data, ANNA))).toBe(true);
    expect(isFieldVisibleTo(field(data, 'f-tech'), audienceForUser(data, BEN))).toBe(false);
    expect(isFieldVisibleTo(field(data, 'f-ben'), audienceForUser(data, BEN))).toBe(true);
    expect(isFieldVisibleTo(field(data, 'f-tech'), audienceForUser(data, CARL))).toBe(false);
    expect(isFieldVisibleTo(field(data, 'f-tech'), PUBLIC_AUDIENCE)).toBe(false);
  });

  it('fails closed on malformed visibleTo (nobody but the owner)', () => {
    const anna = audienceForUser(sample(), ANNA);
    for (const visibleTo of [null, 't-tech', [], { teamIds: 't-tech' }, { teamIds: ['t-tech', 1] }, { teamIds: ['t-tech'], x: 1 }]) {
      const restricted = { visibleTo } as unknown as PlanField;
      expect(isRestrictedField(restricted)).toBe(true);
      expect(isFieldVisibleTo(restricted, anna)).toBe(false);
    }
  });

  it('unites every person linked to the account and their teams', () => {
    const data = makeWorkshop({
      persons: [
        { id: 'p1', name: 'A', color: '#000000', userId: 5, teamId: 't1' },
        { id: 'p2', name: 'B', color: '#000000', userId: 5 },
        { id: 'p3', name: 'C', color: '#000000', userId: 6, teamId: 't2' },
      ],
    });
    const audience = audienceForUser(data, 5);
    expect([...audience.personIds]).toEqual(['p1', 'p2']);
    expect([...audience.teamIds]).toEqual(['t1']);
    expect(audienceForUser(data, null)).toBe(PUBLIC_AUDIENCE);
  });
});

describe('redactPlanFields', () => {
  it('removes hidden fields and their values on every day and level, keeps visibleTo of visible ones', () => {
    const data = sample();
    const forAnna = redactPlanFields(data, audienceForUser(data, ANNA));
    expect(ids(forAnna)).toEqual(['f-pub', 'f-tech']);
    expect(field(forAnna, 'f-tech').visibleTo).toEqual({ teamIds: ['t-tech'] });
    expect(forAnna.items[0].fieldValues).toEqual({ 'f-pub': 'Saal 1', 'f-tech': 'GEHEIM-a' });
    expect(forAnna.items[1].children![0].fieldValues).toEqual({ 'f-tech': 'GEHEIM-g1' });
    expect(forAnna.days![1].items![0].fieldValues).toEqual({ 'f-pub': 'Saal 2' });
    expect(countHiddenFields(data, audienceForUser(data, ANNA))).toBe(2);
    // The input stays as it was.
    expect(data.items[0].fieldValues?.['f-ben']).toBe('GEHEIM-ben');
  });

  it('gives anonymous readers only unrestricted fields, without values of unknown fields', () => {
    const data = sample();
    const text = JSON.stringify(redactPlanFields(data, PUBLIC_AUDIENCE));
    expect(text).not.toContain('GEHEIM');
    expect(text).not.toContain('visibleTo');
    expect(countHiddenFields(data, PUBLIC_AUDIENCE)).toBe(3);
  });

  it('drops the fields key and empty fieldValues when nothing is left', () => {
    const data = makeWorkshop({
      fields: [{ id: 'x', name: 'X', type: 'longtext', visibleTo: {} }],
      items: [makeBlock({ id: 'i', fieldValues: { x: 'GEHEIM' } })],
    });
    const out = redactPlanFields(data, PUBLIC_AUDIENCE);
    expect('fields' in out).toBe(false);
    expect('fieldValues' in out.items[0]).toBe(false);
  });

  it('hides every definition sharing an id with a hidden one (fail closed)', () => {
    const data = makeWorkshop({
      fields: [{ id: 'x', name: 'a', type: 'longtext' }, { id: 'x', name: 'b', type: 'longtext', visibleTo: {} }],
      items: [makeBlock({ id: 'i', fieldValues: { x: 'GEHEIM' } })],
    });
    expect(JSON.stringify(redactPlanFields(data, PUBLIC_AUDIENCE))).not.toContain('GEHEIM');
    expect(countHiddenFields(data, PUBLIC_AUDIENCE)).toBe(2);
  });

  it('returns the same object without restricted fields (fast path)', () => {
    const data = makeWorkshop({
      fields: [{ id: 'x', name: 'X', type: 'longtext' }],
      items: [makeBlock({ fieldValues: { x: '1', orphan: '2' } })],
    });
    expect(redactPlanFields(data, PUBLIC_AUDIENCE)).toBe(data);
    expect(hasRestrictedFields(data)).toBe(false);
    expect(hasRestrictedFields(sample())).toBe(true);
  });
});

describe('snapshot links', () => {
  it('never contain restricted fields or account links, whoever builds them', () => {
    const url = buildSnapshotUrl(sample());
    const decoded = decodeWorkshopFromUrl(url.slice(url.indexOf('#data=') + '#data='.length))!;
    expect(ids(decoded)).toEqual(['f-pub']);
    const text = JSON.stringify(decoded);
    expect(text).not.toContain('GEHEIM');
    expect(text).not.toContain('userId');
    expect(text).not.toContain('visibleTo');
    expect(decoded.items[0].fieldValues).toEqual({ 'f-pub': 'Saal 1' });
  });
});

describe('visibleTo in field mutations', () => {
  it('normalises: unique non-empty ids, empty lists dropped, malformed → owner only', () => {
    expect(normalizeFieldVisibility({ teamIds: ['t', 't', ''], personIds: [] })).toEqual({ teamIds: ['t'] });
    expect(normalizeFieldVisibility({ personIds: ['p'], other: [] })).toEqual({});
    expect(normalizeFieldVisibility('everyone')).toEqual({});
    expect(normalizeFieldVisibility({ personIds: Array.from({ length: 600 }, (_, i) => `p${i}`) }).personIds).toHaveLength(500);
  });

  it('compares restrictions canonically', () => {
    expect(sameFieldVisibility({ visibleTo: { teamIds: ['b', 'a', 'a'], personIds: [] } }, { visibleTo: { teamIds: ['a', 'b'] } })).toBe(true);
    expect(sameFieldVisibility({ visibleTo: {} }, {})).toBe(false);
    expect(sameFieldVisibility({}, {})).toBe(true);
    expect(sameFieldVisibility({ visibleTo: { teamIds: ['a'] } }, { visibleTo: { personIds: ['a'] } })).toBe(false);
  });

  it('creates, adds, changes and lifts restrictions', () => {
    const created = createPlanField('Regie', 'longtext', { visibleTo: { teamIds: ['t', 't'] } });
    expect(created.visibleTo).toEqual({ teamIds: ['t'] });
    expect('visibleTo' in createPlanField('Raum', 'longtext', { visibleTo: null })).toBe(false);

    let data = addField(makeWorkshop(), created);
    expect(field(data, created.id).visibleTo).toEqual({ teamIds: ['t'] });
    data = updateField(data, created.id, { visibleTo: { personIds: ['p'] } });
    expect(field(data, created.id).visibleTo).toEqual({ personIds: ['p'] });
    data = updateField(data, created.id, { visibleTo: null });
    expect('visibleTo' in field(data, created.id)).toBe(false);
    // Renaming keeps the restriction; an equal one keeps its stored form.
    data = updateField(data, created.id, { visibleTo: { teamIds: ['b', 'a'] } });
    data = updateField(data, created.id, { name: 'Technik', visibleTo: { teamIds: ['a', 'b'] } });
    expect(field(data, created.id)).toMatchObject({ name: 'Technik', visibleTo: { teamIds: ['b', 'a'] } });
    expect(field(removeField(data, 'unknown'), created.id).visibleTo).toEqual({ teamIds: ['b', 'a'] });
  });

  it('counts fields hidden from this person towards the limit', () => {
    const data = makeWorkshop({ fields: Array.from({ length: 18 }, (_, i) => ({ id: `f${i}`, name: `F${i}`, type: 'longtext' as const })) });
    expect(canAddField(data)).toBe(true);
    expect(canAddField(data, 18)).toBe(false);
    expect(ids(addField(data, createPlanField('Neu', 'longtext'), 18))).toHaveLength(18);
    expect(ids(addField(data, createPlanField('Neu', 'longtext'), 19))).toHaveLength(19);
  });

  it('keeps visibleTo on import and never turns a malformed one into "everyone"', () => {
    const data = makeWorkshop({
      fields: [
        { id: 'a', name: 'A', type: 'longtext', visibleTo: { teamIds: ['t', 't'] } },
        { id: 'b', name: 'B', type: 'longtext', visibleTo: 'kaputt' as unknown as PlanField['visibleTo'] },
        { id: 'c', name: 'C', type: 'longtext' },
      ],
    });
    const cleaned = sanitizePlanFields(data);
    expect(cleaned.fields).toEqual([
      { id: 'a', name: 'A', type: 'longtext', visibleTo: { teamIds: ['t'] } },
      { id: 'b', name: 'B', type: 'longtext', visibleTo: {} },
      { id: 'c', name: 'C', type: 'longtext' },
    ]);
  });
});

describe('the access rule (only the owner changes who reads a restricted field)', () => {
  const after = (edit: (data: WorkshopData) => void): WorkshopData => {
    const data = structuredClone(sample());
    edit(data);
    return data;
  };

  it('lists the accounts that read a field, without the owner', () => {
    const data = sample();
    data.persons.push({ id: 'p-olga', name: 'Olga', color: '#000000', teamId: 't-tech', userId: OWNER });
    expect([...fieldReaderAccounts(data, field(data, 'f-tech'), OWNER)]).toEqual([ANNA]);
    expect([...fieldReaderAccounts(data, field(data, 'f-tech'), null)].sort()).toEqual([OWNER, ANNA]);
  });

  it('allows edits that leave every restriction and its readers alone', () => {
    expect(visibilityViolation(sample(), after((d) => d.items.pop()), OWNER)).toBeNull();
    expect(visibilityViolation(sample(), after((d) => d.fields!.push({ id: 'n', name: 'N', type: 'longtext' })), OWNER)).toBeNull();
    expect(visibilityViolation(sample(), after((d) => d.fields!.splice(1, 1)), OWNER)).toBeNull();
    expect(visibilityViolation(sample(), after((d) => { delete d.persons[0].userId; }), OWNER)).toBeNull();
    expect(visibilityViolation(sample(), after((d) => { d.fields![1].visibleTo = { teamIds: ['t-tech', 't-tech'] }; }), OWNER)).toBeNull();
    // A person linked to the owner joining the team widens nothing.
    expect(visibilityViolation(sample(), after((d) => { d.persons[2].userId = OWNER; }), OWNER)).toBeNull();
  });

  it('refuses added, changed or lifted restrictions', () => {
    expect(visibilityViolation(sample(), after((d) => { d.fields![1].visibleTo = { personIds: ['p-ben'] }; }), OWNER)).toBe('changed');
    expect(visibilityViolation(sample(), after((d) => { delete d.fields![1].visibleTo; }), OWNER)).toBe('changed');
    expect(visibilityViolation(sample(), after((d) => { d.fields![0].visibleTo = {}; }), OWNER)).toBe('changed');
    expect(visibilityViolation(sample(), after((d) => d.fields!.push({ id: 'n', name: 'N', type: 'longtext', visibleTo: {} })), OWNER)).toBe('added');
  });

  it('refuses changes that let another account read a restricted field', () => {
    expect(visibilityViolation(sample(), after((d) => { d.persons[2].userId = CARL; }), OWNER)).toBe('widened');
    expect(visibilityViolation(sample(), after((d) => { d.persons[1].teamId = 't-tech'; }), OWNER)).toBe('widened');
    expect(visibilityViolation(sample(), after((d) => {
      d.persons.push({ id: 'p-carl', name: 'Carl', color: '#000000', teamId: 't-tech', userId: CARL });
    }), OWNER)).toBe('widened');
  });

  it('checks the fields hidden from this person through their audiences (ids only)', () => {
    // Ben sees neither field; a hidden one is read by team Technik, another by Ben's person.
    const visible = (data: WorkshopData) => ({ ...data, fields: [] });
    const hidden = [{ teamIds: ['t-tech'] }, { personIds: ['p-carl'] }];
    const base = visible(sample());
    // Ben's own person joins the team: only the hidden audience reveals the refusal.
    const joined = visible(after((d) => { d.persons[1].teamId = 't-tech'; }));
    expect(visibilityViolation(base, joined, OWNER)).toBeNull();
    expect(visibilityViolation(base, joined, OWNER, hidden)).toBe('widened');
    // Undoing the deletion of a person a hidden field names, now linked to an account.
    const withCarl = visible(after((d) => { d.persons.push({ id: 'p-carl', name: 'Carl', color: '#000000', userId: CARL }); }));
    expect(visibilityViolation(base, withCarl, OWNER, hidden)).toBe('widened');
    // Narrowing and unrelated edits stay allowed.
    expect(visibilityViolation(base, visible(after((d) => { delete d.teams; })), OWNER, hidden)).toBeNull();
    expect(visibilityViolation(base, visible(after((d) => d.items.pop())), OWNER, hidden)).toBeNull();
    // A malformed or empty audience: only the owner reads it, nothing can widen it.
    expect(visibilityViolation(base, joined, OWNER, [{}])).toBeNull();
  });

  it('never refuses what the "+" on cards writes: new persons (by name or for an account, without a team) and assignments', () => {
    const hidden = [{ teamIds: ['t-tech'] }, { personIds: ['p-ben'] }];
    // A person for another member's account, as AssignPersonsPopover creates it: fresh id, no team.
    const linked = after((d) => {
      d.persons.push({ id: 'p-new', name: 'Carl', color: '#000000', userId: CARL });
      d.items[0].personIds = ['p-new', 'p-anna', 'p-cleo'];
    });
    expect(visibilityViolation(sample(), linked, OWNER)).toBeNull();
    expect(visibilityViolation(sample(), linked, OWNER, hidden)).toBeNull();
    // A person created by typing a name: no account at all.
    const typed = after((d) => { d.persons.push({ id: 'p-karl', name: 'Karl', color: '#000000' }); });
    expect(visibilityViolation(sample(), typed, OWNER, hidden)).toBeNull();
    // Keeps the guard honest: the same account in the restricted team would widen it.
    const inTeam = after((d) => { d.persons.push({ id: 'p-new', name: 'Carl', color: '#000000', userId: CARL, teamId: 't-tech' }); });
    expect(visibilityViolation(sample(), inTeam, OWNER)).toBe('widened');
  });

  it('names the audience of a restricted field (teams first, existing entries only)', () => {
    const data = sample();
    const persons = data.persons;
    const teams = data.teams!;
    expect(fieldAudienceNames({ visibleTo: { personIds: ['p-ben', 'gone'], teamIds: ['t-tech'] } }, persons, teams)).toEqual(['Technik', 'Ben']);
    expect(fieldAudienceNames({ visibleTo: {} }, persons, teams)).toEqual([]);
    expect(fieldAudienceNames({ visibleTo: 'kaputt' as unknown as PlanField['visibleTo'] }, persons, teams)).toEqual([]);
  });
});

describe('saving with a refused visibility change', () => {
  it('is a rejected save (the write access holds), not "forbidden"', () => {
    const error = (status: number, code: string) => new ApiError({ status, code: code as never, message: 'x' });
    expect(failureReasonForError(error(403, 'visibility_owner_only'))).toBe('rejected');
    expect(failureReasonForError(error(403, 'forbidden'))).toBe('forbidden');
    expect(failureReasonForError(error(403, 'csrf'))).toBe('server');
    expect(failureReasonForError(error(422, 'validation'))).toBe('rejected');
  });
});
