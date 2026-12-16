import { useEffect } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useWorkshop } from '@/hooks/useWorkshop';
import type { WorkshopSource } from '@/lib/workshopServer';
import { clearAllStorage } from './test-helpers';
import { serveSession, stopServing, type ServedSession } from './planner-session';
import { createEmptyWorkshop, type WorkshopData } from '@/types/workshop';

/*
 * Plan mutations of package PPL: default durations of categories
 * (`BlockType.defaultDuration`) and links of persons to accounts
 * (`Person.userId`), through `useWorkshop` and the fake API.
 */

type Hook = ReturnType<typeof useWorkshop>;

function Probe({ source, onReady }: { source: WorkshopSource; onReady: (hook: Hook) => void }) {
  const hook = useWorkshop(source);
  useEffect(() => onReady(hook), [hook, onReady]);
  return null;
}

let served: ServedSession;

const renderSession = async (data: WorkshopData) => {
  served = serveSession(data);
  let hook!: Hook;
  render(
    <MemoryRouter>
      <Probe source={served.source} onReady={(next) => { hook = next; }} />
    </MemoryRouter>,
  );
  await waitFor(() => expect(hook.isLoading).toBe(false));
  return () => hook;
};

/** The plan as the fake API stores it (saves are debounced). */
const stored = (): WorkshopData => served.api.sessions.get(served.sessionId)!.data;

const plan = (): WorkshopData => ({
  ...createEmptyWorkshop(),
  blockTypes: [
    { id: 'talk', name: 'Vortrag', color: '#123456', defaultDuration: 30 },
    { id: 'plain', name: 'Frei', color: '#654321' },
  ],
  persons: [{ id: 'p1', name: 'Alex', color: '#1d4ed8', userId: 4 }],
});

describe('useWorkshop: default durations of categories', () => {
  beforeEach(() => clearAllStorage());
  afterEach(stopServing);

  it('removes the default with null and never stores null', async () => {
    const hook = await renderSession(plan());
    act(() => hook().updateBlockType('talk', { defaultDuration: null }));
    expect(hook().workshop.blockTypes[0]).toEqual({ id: 'talk', name: 'Vortrag', color: '#123456' });
    await waitFor(() => expect(stored().blockTypes[0]).toEqual({ id: 'talk', name: 'Vortrag', color: '#123456' }), { timeout: 4000 });
  });

  it('sets a valid default, ignores invalid ones and keeps it when other keys change', async () => {
    const hook = await renderSession(plan());
    act(() => hook().updateBlockType('plain', { defaultDuration: 45 }));
    expect(hook().workshop.blockTypes[1].defaultDuration).toBe(45);
    act(() => hook().updateBlockType('plain', { name: 'Neu' }));
    expect(hook().workshop.blockTypes[1]).toMatchObject({ name: 'Neu', defaultDuration: 45 });
    act(() => hook().updateBlockType('plain', { defaultDuration: 0 }));
    expect(hook().workshop.blockTypes[1]).not.toHaveProperty('defaultDuration');
  });

  it('adds a category with a valid default only', async () => {
    const hook = await renderSession(plan());
    act(() => { hook().addBlockType({ name: 'A', color: '#111111', defaultDuration: 20 }); });
    act(() => { hook().addBlockType({ name: 'B', color: '#222222', defaultDuration: 2.5 }); });
    const [, , a, b] = hook().workshop.blockTypes;
    expect(a).toMatchObject({ name: 'A', defaultDuration: 20 });
    expect(b).not.toHaveProperty('defaultDuration');
  });
});

describe('useWorkshop: persons linked to accounts', () => {
  beforeEach(() => clearAllStorage());
  afterEach(stopServing);

  it('adds a person for an account once and returns the existing person afterwards', async () => {
    const hook = await renderSession(plan());
    let first = '';
    act(() => { first = hook().addPerson({ name: 'Bea', color: '#047857', userId: 7 }); });
    let second = '';
    act(() => { second = hook().addPerson({ name: 'Bea again', color: '#047857', userId: 7 }); });
    expect(second).toBe(first);
    expect(hook().workshop.persons.filter((person) => person.userId === 7)).toHaveLength(1);
    let existing = '';
    act(() => { existing = hook().addPerson({ name: 'Alex 2', color: '#000000', userId: 4 }); });
    expect(existing).toBe('p1');
    expect(hook().workshop.persons).toHaveLength(2);
  });

  it('drops an invalid account id when adding', async () => {
    const hook = await renderSession(plan());
    act(() => { hook().addPerson({ name: 'Cem', color: '#000000', userId: 1.5 }); });
    expect(hook().workshop.persons.at(-1)).not.toHaveProperty('userId');
  });

  it('unlinks with userId undefined and keeps the person and its other keys', async () => {
    const hook = await renderSession(plan());
    act(() => hook().updatePerson('p1', { name: 'alex.m' }));
    expect(hook().workshop.persons[0]).toEqual({ id: 'p1', name: 'alex.m', color: '#1d4ed8', userId: 4 });
    act(() => hook().updatePerson('p1', { userId: undefined }));
    expect(hook().workshop.persons[0]).toEqual({ id: 'p1', name: 'alex.m', color: '#1d4ed8' });
    await waitFor(() => expect(stored().persons[0]).toEqual({ id: 'p1', name: 'alex.m', color: '#1d4ed8' }), { timeout: 4000 });
  });
});
