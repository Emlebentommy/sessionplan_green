/**
 * „Zusammenlegen“ (wave 6, R5) outside the planner:
 * - the merge form from both sides (account fixed / person fixed): choices,
 *   same-name suggestion first, name choice only when names differ, preview,
 *   the predicted refusal for someone who is not the owner, a refusal of the
 *   server shown in the form, Escape;
 * - the share dialog of the session overview against the fake API: the
 *   owner's people list with the persons' status, merge, „Hinzufügen“; an
 *   editor's own section (allowed merge and the refusal); Escape closes only
 *   the form; a share change reloads the overview's copy.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { toast } from 'sonner';
import { ShareDialog, type ShareDialogProps } from '@/modules/planner/ShareDialog';
import { MergePersonForm } from '@/components/share/MergePersonForm';
import { MemberPersonStatus } from '@/components/share/MemberPersonStatus';
import { AuthProvider } from '@/contexts/AuthContext';
import { ApiError, setCsrfToken } from '@/lib/api/client';
import { personLinkErrorMessage, personLinkFailedText, personLinkSuccessMessage, type PersonMergeEnv } from '@/lib/personMerge';
import { resetPrefs } from '@/lib/userPrefsStore';
import type { SharePermission } from '@/lib/api/types';
import type { TFunction } from 'i18next';
import type { Person, PlanField, WorkshopData } from '@/types/workshop';
import { createFakeApi, type FakeApi } from './fake-api';
import { makeBlock, makeWorkshop } from './test-helpers';

const i18n = vi.hoisted(() => {
  const t = (key: string, options?: Record<string, unknown>) =>
    options && Object.keys(options).length > 0 ? `${key} ${Object.values(options).join(' ')}` : key;
  return { t, i18n: { language: 'de' } };
});
vi.mock('react-i18next', () => ({
  useTranslation: () => i18n,
  initReactI18next: { type: '3rdParty', init: () => {} },
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock('@/hooks/use-mobile', () => ({ useIsMobile: () => false }));

globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const OLGA = 1;
const ALEX = 2;
const BEA = 3;
const CARL = 4;

const BUDGET: PlanField = { id: 'f-budget', name: 'Budget', type: 'longtext', visibleTo: { personIds: ['p-bea'] } };

const persons = (): Person[] => [
  { id: 'p-olga', name: 'Olga', color: '#111111', userId: OLGA },
  { id: 'p-alex', name: 'Alex', color: '#222222', userId: ALEX },
  // Entered by hand before Bea had access …
  { id: 'p-bea', name: 'Bea Berg', color: '#333333', teamId: 't-tech' },
  { id: 'p-jana', name: 'Jana', color: '#444444' },
  // … and added by the server when the session was shared with her.
  { id: 'p-bea-auto', name: 'Bea Berg', color: '#555555', userId: BEA },
];

const plan = ({ restricted = false }: { restricted?: boolean } = {}): WorkshopData => makeWorkshop({
  workshop: { ...makeWorkshop().workshop, title: 'Retreat' },
  persons: persons(),
  teams: [{ id: 't-tech', name: 'Technik', color: '#0ea5e9' }],
  ...(restricted && { fields: [BUDGET] }),
  items: [
    makeBlock({ id: 'b1', title: 'Begrüßung', personIds: ['p-bea'] }),
    makeBlock({ id: 'b2', title: 'Workshop', personIds: ['p-bea', 'p-jana'] }),
    makeBlock({ id: 'b3', title: 'Abschluss', personIds: ['p-bea-auto'] }),
  ],
});

const setup = ({ as = OLGA, restricted = false }: { as?: number; restricted?: boolean } = {}) => {
  const api = createFakeApi({
    users: [
      { id: OLGA, name: 'Olga', email: 'olga@example.org' },
      { id: ALEX, name: 'Alex', email: 'alex@example.org' },
      { id: BEA, name: 'Bea Berg', email: 'bea@example.org' },
      { id: CARL, name: 'Carl', email: 'carl@example.org' },
    ],
  });
  const shares: Record<number, SharePermission> = { [ALEX]: 'edit', [BEA]: 'view', [CARL]: 'view' };
  const session = api.addSession({ ownerId: OLGA, data: plan({ restricted }), shares });
  setCsrfToken(api.loginAs(as));
  api.install();
  return { api, sessionId: session.id };
};

const renderDialog = (api: FakeApi, props: Partial<ShareDialogProps> & Pick<ShareDialogProps, 'sessionId'>) => {
  const all: ShareDialogProps = { open: true, onOpenChange: vi.fn(), title: 'Retreat', permission: 'owner', ...props };
  const router = createMemoryRouter(
    [{ path: '/s/:sessionId', element: <ShareDialog {...all} /> }],
    { initialEntries: [`/s/${props.sessionId}`] },
  );
  render(
    <AuthProvider initialState={api.authState()}>
      <RouterProvider router={router} />
    </AuthProvider>,
  );
  return all;
};

const serverPersons = (api: FakeApi, sessionId: string) => api.sessions.get(sessionId)!.data.persons ?? [];
const rowOf = (userId: number) => document.querySelector<HTMLElement>(`[data-member-person="${userId}"]`)!;
const radios = (form: HTMLElement) => within(form).getAllByRole('radio') as HTMLInputElement[];
const radioLabels = (form: HTMLElement) => radios(form).map((radio) => radio.closest('label')!.textContent);

beforeEach(() => {
  vi.mocked(toast.success).mockClear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setCsrfToken(null);
  resetPrefs();
});

// ── The form and the status line on their own ───────────────────────────────

const envOf = (overrides: Partial<PersonMergeEnv> = {}): PersonMergeEnv => ({
  plan: plan(),
  members: [{ id: OLGA, name: 'Olga' }, { id: ALEX, name: 'Alex' }, { id: BEA, name: 'Bea Berg' }, { id: CARL, name: 'Carl' }],
  ownerId: OLGA,
  currentUserId: OLGA,
  isOwner: true,
  hiddenAudiences: [],
  link: vi.fn(async () => ({ ok: true as const })),
  ...overrides,
});

describe('merge form, account fixed (share dialog)', () => {
  it('offers the persons without account, the same name first and chosen, and previews what happens', () => {
    const env = envOf();
    render(<MergePersonForm env={env} fixed={{ kind: 'account', member: { id: BEA, name: 'Bea Berg' } }} onDone={vi.fn()} onCancel={vi.fn()} />);
    const form = document.querySelector<HTMLElement>('[data-merge-form="account"]')!;
    expect(within(form).getByText('merge.question Bea Berg')).toBeInTheDocument();
    expect(radioLabels(form)).toEqual([
      'BBBea Bergmerge.sameNameTechnik · merge.assignments 2',
      'JJanamerge.assignments 1',
    ]);
    expect(radios(form)[0]).toBeChecked();
    // The focus is on the chosen person.
    expect(radios(form)[0]).toHaveFocus();
    // Same name: no name choice. The automatic entry (1 assignment) goes into the chosen person.
    expect(form.querySelector('[data-merge-name-choice]')).toBeNull();
    expect(within(form.querySelector<HTMLElement>('[data-merge-preview]')!).getAllByRole('listitem').map((li) => li.textContent))
      .toEqual(['merge.absorb Bea Berg 1']);
    expect(within(form).getByText('merge.explain')).toBeInTheDocument();
  });

  it('chooses nothing without a same-name suggestion and asks for the name when the names differ', async () => {
    const env = envOf();
    render(<MergePersonForm env={env} fixed={{ kind: 'account', member: { id: CARL, name: 'Carl' } }} onDone={vi.fn()} onCancel={vi.fn()} />);
    const form = document.querySelector<HTMLElement>('[data-merge-form="account"]')!;
    expect(radios(form).some((radio) => radio.checked)).toBe(false);
    expect(within(form).getByRole('button', { name: 'merge.confirm' })).toBeDisabled();

    fireEvent.click(radios(form)[1]); // Jana
    const choice = form.querySelector<HTMLElement>('[data-merge-name-choice]')!;
    expect(within(choice).getAllByRole('radio').map((radio) => radio.closest('label')!.textContent))
      .toEqual(['merge.keepName Jana', 'merge.accountName Carl']);
    fireEvent.click(within(choice).getByRole('radio', { name: 'merge.accountName Carl' }));
    fireEvent.click(within(form).getByRole('button', { name: 'merge.confirm' }));
    await waitFor(() => expect(env.link).toHaveBeenCalledWith({
      userId: CARL, personId: 'p-jana', useAccountName: true, personName: 'Carl', accountName: 'Carl',
    }));
  });

  it('names the restricted fields the account gains, for the owner', () => {
    render(<MergePersonForm
      env={envOf({ plan: plan({ restricted: true }) })}
      fixed={{ kind: 'account', member: { id: BEA, name: 'Bea Berg' } }}
      onDone={vi.fn()}
      onCancel={vi.fn()}
    />);
    expect(screen.getByText('merge.widen Bea Berg „Budget“')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'merge.confirm' })).toBeEnabled();
  });

  it('tells someone who is not the owner that only the owner can do a merge that changes who reads a restricted field', () => {
    // The editor does not see „Budget“; its audience comes with the session.
    const editorPlan = { ...plan(), fields: [] };
    render(<MergePersonForm
      env={envOf({ plan: editorPlan, isOwner: false, currentUserId: ALEX, hiddenAudiences: [{ personIds: ['p-bea'] }] })}
      fixed={{ kind: 'account', member: { id: BEA, name: 'Bea Berg' } }}
      onDone={vi.fn()}
      onCancel={vi.fn()}
    />);
    expect(screen.getByRole('alert')).toHaveTextContent('merge.ownerOnly');
    expect(screen.getByRole('button', { name: 'merge.confirm' })).toBeDisabled();
    // A refused merge promises nothing: no preview of what would be merged next to the reason.
    expect(document.querySelector('[data-merge-preview]')).toBeNull();
    expect(document.body.textContent).not.toContain('merge.absorb');
    // Another person does not change who reads it: allowed.
    fireEvent.click(screen.getByRole('radio', { name: /Jana/ }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'merge.confirm' })).toBeEnabled();
  });

  it('shows a refusal of the server in the form and stays open; Escape cancels the form', async () => {
    const onDone = vi.fn();
    const onCancel = vi.fn();
    const env = envOf({ link: vi.fn(async () => ({ ok: false as const, message: 'Zusammenlegen kann hier nur die Eigentümer*in.' })) });
    render(<MergePersonForm env={env} fixed={{ kind: 'account', member: { id: BEA, name: 'Bea Berg' } }} onDone={onDone} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'merge.confirm' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Zusammenlegen kann hier nur die Eigentümer*in.');
    expect(onDone).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'merge.confirm' })).toBeEnabled();

    fireEvent.keyDown(screen.getAllByRole('radio')[0], { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('says so when there is nobody without account', () => {
    const onlyLinked = { ...plan(), persons: persons().filter((person) => person.userId !== undefined) };
    render(<MergePersonForm env={envOf({ plan: onlyLinked })} fixed={{ kind: 'account', member: { id: CARL, name: 'Carl' } }} onDone={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByText('merge.none')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'merge.confirm' })).toBeNull();
  });
});

describe('merge form, person fixed („Mitwirkende“ row menu)', () => {
  it('offers the accounts with access: same name first, then those without person, then the others', async () => {
    const env = envOf();
    const onDone = vi.fn();
    render(<MergePersonForm env={env} fixed={{ kind: 'person', personId: 'p-bea' }} onDone={onDone} onCancel={vi.fn()} />);
    const form = document.querySelector<HTMLElement>('[data-merge-form="person"]')!;
    expect(within(form).getByText('merge.questionPerson Bea Berg')).toBeInTheDocument();
    expect(radioLabels(form)).toEqual([
      'BBBea Bergmerge.sameNamemerge.alreadyListed Bea Berg',
      'CCarl',
      'Omerge.you Olgamerge.alreadyListed Olga',
      'AAlexmerge.alreadyListed Alex',
    ]);
    // Accounts name themselves: the same-name one is a hint, never chosen beforehand.
    expect(radios(form).some((radio) => radio.checked)).toBe(false);
    expect(within(form).getByRole('button', { name: 'merge.confirm' })).toBeDisabled();
    fireEvent.click(radios(form)[0]);
    fireEvent.click(within(form).getByRole('button', { name: 'merge.confirm' }));
    await waitFor(() => expect(env.link).toHaveBeenCalledWith({
      userId: BEA, personId: 'p-bea', useAccountName: false, personName: 'Bea Berg', accountName: 'Bea Berg',
    }));
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('tells same-name accounts apart by their address for the owner and chooses none of them', () => {
    // „Anna Schmidt“ reads a restricted field; someone with the edit link called their account the same.
    const persons: Person[] = [{ id: 'p-anna', name: 'Anna Schmidt', color: '#111111' }];
    const env = envOf({
      plan: makeWorkshop({ persons, items: [] }),
      members: [
        { id: OLGA, name: 'Olga', email: 'olga@example.org' },
        { id: 7, name: 'Anna Schmidt', email: 'anna.s@example.org' },
        { id: 8, name: 'Anna Schmidt', email: 'mallory@example.net' },
      ],
    });
    render(<MergePersonForm env={env} fixed={{ kind: 'person', personId: 'p-anna' }} onDone={vi.fn()} onCancel={vi.fn()} />);
    const form = document.querySelector<HTMLElement>('[data-merge-form="person"]')!;
    expect(radioLabels(form)).toEqual([
      'ASAnna Schmidtmerge.sameNameanna.s@example.org',
      'ASAnna Schmidtmerge.sameNamemallory@example.net',
      'Omerge.you Olgaolga@example.org',
    ]);
    expect(radios(form).some((radio) => radio.checked)).toBe(false);
    expect(within(form).getByRole('button', { name: 'merge.confirm' })).toBeDisabled();
  });

  it('shows no address where none is known (editors) and still chooses nothing', () => {
    const env = envOf({ isOwner: false, currentUserId: ALEX });
    render(<MergePersonForm env={env} fixed={{ kind: 'person', personId: 'p-bea' }} onDone={vi.fn()} onCancel={vi.fn()} />);
    const form = document.querySelector<HTMLElement>('[data-merge-form="person"]')!;
    expect(form.textContent).not.toContain('@');
    expect(radios(form).some((radio) => radio.checked)).toBe(false);
  });
});

describe('merge form, account fixed: more than one person with the name', () => {
  it('chooses none of them', () => {
    const persons: Person[] = [
      { id: 'p-b1', name: 'Bea Berg', color: '#111111' },
      { id: 'p-b2', name: 'bea  berg', color: '#222222' },
    ];
    render(<MergePersonForm env={envOf({ plan: makeWorkshop({ persons, items: [] }) })} fixed={{ kind: 'account', member: { id: BEA, name: 'Bea Berg' } }} onDone={vi.fn()} onCancel={vi.fn()} />);
    const form = document.querySelector<HTMLElement>('[data-merge-form="account"]')!;
    expect(radios(form)).toHaveLength(2);
    expect(radios(form).some((radio) => radio.checked)).toBe(false);
  });
});

describe('status of an account among the persons', () => {
  const renderStatus = (member: { id: number; name: string }, env = envOf()) => {
    const onOpenChange = vi.fn();
    render(<MemberPersonStatus env={env} member={member} open={false} onOpenChange={onOpenChange} />);
    return { env, onOpenChange };
  };

  it('suggests the merge when a person without account has the same name (case, accents and spaces ignored)', () => {
    const env = envOf({ plan: { ...plan(), persons: [...persons().filter((p) => p.id !== 'p-bea'), { id: 'p-b2', name: ' béa   BERG', color: '#000000' }] } });
    const { onOpenChange } = renderStatus({ id: BEA, name: 'Bea Berg' }, env);
    const status = document.querySelector('[data-member-person-status]')!;
    expect(status.textContent).toBe('persons.suggest  béa   BERG');
    const merge = screen.getByRole('button', { name: /^persons\.mergeLabel/ });
    expect(merge.getAttribute('aria-describedby')).toBe(status.id);
    fireEvent.click(merge);
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it('says that an account is missing and adds it', async () => {
    const { env } = renderStatus({ id: CARL, name: 'Carl' });
    expect(screen.getByText('persons.missing')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'persons.addLabel Carl' }));
    await waitFor(() => expect(env.link).toHaveBeenCalledWith({ userId: CARL, personName: 'Carl', accountName: 'Carl' }));
    // Persons without account exist: merging is offered too.
    expect(screen.getByRole('button', { name: 'persons.mergeAnyLabel Carl' })).toBeInTheDocument();
  });

  it('names a linked person called differently, and is quiet for a linked person of the same name', () => {
    const env = envOf({ plan: { ...plan(), persons: persons().filter((person) => person.userId !== undefined) } });
    renderStatus({ id: ALEX, name: 'Alex Meier' }, env);
    expect(screen.getByText('persons.as Alex')).toBeInTheDocument();
    cleanup();
    const { container } = render(<MemberPersonStatus env={env} member={{ id: ALEX, name: 'Alex' }} open={false} onOpenChange={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('messages', () => {
  const t = i18n.t as unknown as TFunction<'share'>;
  it('shows the server message of a 422, the UI text for a refusal because of restricted fields', () => {
    const refused = new ApiError({ status: 403, code: 'visibility_owner_only', message: 'Diese Person ist für eingeschränkte Felder freigegeben.' });
    expect(personLinkErrorMessage(refused, t, 'merge.failed')).toBe('merge.ownerOnly');
    const gone = new ApiError({ status: 422, code: 'validation', message: 'x', fields: { personId: 'Diese Person gibt es in der Session nicht (mehr).' } });
    expect(personLinkErrorMessage(gone, t, 'merge.failed')).toBe('Diese Person gibt es in der Session nicht (mehr).');
    const offline = new ApiError({ status: 0, code: 'offline', message: 'offline' });
    expect(personLinkErrorMessage(offline, t, 'merge.failed')).toBe('merge.failed errors.offline');
  });

  it('words the confirmation by what happened', () => {
    const merged = { userId: BEA, personId: 'p-bea', personName: 'Bea Berg', accountName: 'Bea Berg' };
    expect(personLinkSuccessMessage(merged, { person: { id: 'p-bea', name: 'Bea Berg', userId: BEA }, changed: true }, t)).toBe('merge.done Bea Berg Bea Berg');
    expect(personLinkSuccessMessage(merged, { person: { id: 'p-bea', name: 'Bea Berg', userId: BEA }, changed: false }, t)).toBe('merge.unchanged Bea Berg Bea Berg');
    const added = { userId: CARL, personName: 'Carl', accountName: 'Carl' };
    expect(personLinkSuccessMessage(added, { person: { id: 'x', name: 'Carl', userId: CARL }, changed: true }, t)).toBe('persons.added Carl');
    expect(personLinkFailedText(added, t)).toBe('merge.addFailed Carl');
    expect(personLinkFailedText(merged, t)).toBe('merge.failed');
  });
});

// ── The share dialog of the session overview (fake API) ─────────────────────

describe('share dialog: persons of accounts with access', () => {
  it('lets the owner merge the suggested person from the overview: one person, its assignments, the dialog shows the answer', async () => {
    const { api, sessionId } = setup();
    renderDialog(api, { sessionId });
    await waitFor(() => expect(rowOf(BEA)).not.toBeNull());
    // A grid item of the dialog that may shrink: long names wrap instead of widening the dialog.
    expect(document.querySelector('[data-share-body]')).toHaveClass('min-w-0');
    expect(within(rowOf(BEA)).getByText('persons.suggest Bea Berg')).toBeInTheDocument();
    // Olga and Alex are listed with their names: nothing to say. Carl has no person yet.
    expect(within(rowOf(CARL)).getByText('persons.missing')).toBeInTheDocument();
    expect(rowOf(OLGA).querySelector('[data-member-person-status]')).toBeNull();

    fireEvent.click(within(rowOf(BEA)).getByRole('button', { name: 'persons.mergeLabel Bea Berg Bea Berg' }));
    const form = rowOf(BEA).querySelector<HTMLElement>('[data-merge-form]')!;
    fireEvent.click(within(form).getByRole('button', { name: 'merge.confirm' }));

    await waitFor(() => expect(api.requestsTo('POST', `/sessions/${sessionId}/persons/link`)).toHaveLength(1));
    expect(api.requestsTo('POST', `/sessions/${sessionId}/persons/link`)[0].body).toEqual({ userId: BEA, personId: 'p-bea', useAccountName: false });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('merge.done Bea Berg Bea Berg'));
    const stored = api.sessions.get(sessionId)!.data;
    expect(stored.persons!.map((person) => [person.id, person.userId ?? null])).toEqual([
      ['p-olga', OLGA], ['p-alex', ALEX], ['p-bea', BEA], ['p-jana', null],
    ]);
    expect(stored.items.map((item) => item.personIds)).toEqual([['p-bea'], ['p-bea', 'p-jana'], ['p-bea']]);
    // The dialog shows the answer: no suggestion any more, the form is closed.
    await waitFor(() => expect(within(rowOf(BEA)).queryByText('persons.suggest Bea Berg')).toBeNull());
    expect(rowOf(BEA).querySelector('[data-merge-form]')).toBeNull();
  });

  it('adds a missing account to the persons', async () => {
    const { api, sessionId } = setup();
    renderDialog(api, { sessionId });
    await waitFor(() => expect(rowOf(CARL)).not.toBeNull());
    fireEvent.click(within(rowOf(CARL)).getByRole('button', { name: 'persons.addLabel Carl' }));
    await waitFor(() => expect(serverPersons(api, sessionId).some((person) => person.userId === CARL && person.name === 'Carl')).toBe(true));
    expect(toast.success).toHaveBeenCalledWith('persons.added Carl');
    await waitFor(() => expect(within(rowOf(CARL)).queryByText('persons.missing')).toBeNull());
  });

  it('closes only the form with Escape and gives the focus back to its button', async () => {
    const { api, sessionId } = setup();
    const props = renderDialog(api, { sessionId });
    await waitFor(() => expect(rowOf(BEA)).not.toBeNull());
    fireEvent.click(within(rowOf(BEA)).getByRole('button', { name: 'persons.mergeLabel Bea Berg Bea Berg' }));
    const radio = within(rowOf(BEA)).getAllByRole('radio')[0];
    expect(radio).toHaveFocus();
    fireEvent.keyDown(radio, { key: 'Escape' });
    expect(rowOf(BEA).querySelector('[data-merge-form]')).toBeNull();
    expect(props.onOpenChange).not.toHaveBeenCalled();
    await waitFor(() => expect(within(rowOf(BEA)).getByRole('button', { name: 'persons.mergeLabel Bea Berg Bea Berg' })).toHaveFocus());
  });

  it('gives an editor its own section: an allowed merge goes through, one that changes who reads a restricted field is refused', async () => {
    const { api, sessionId } = setup({ as: ALEX, restricted: true });
    renderDialog(api, { sessionId, permission: 'edit', owner: { id: OLGA, name: 'Olga' } });
    const section = await screen.findByRole('list', { name: 'persons.listLabel' });
    await waitFor(() => expect(within(section).getAllByRole('listitem')).toHaveLength(4));
    expect(within(section).getAllByRole('listitem').map((li) => li.querySelector('.truncate')!.textContent))
      .toEqual(['Olga', 'people.you Alex', 'Bea Berg', 'Carl']);

    // Bea's hand-made entry may read „Budget“ (hidden from the editor): merging it would let Bea read it.
    fireEvent.click(within(rowOf(BEA)).getByRole('button', { name: 'persons.mergeLabel Bea Berg Bea Berg' }));
    expect(within(rowOf(BEA)).getByRole('alert')).toHaveTextContent('merge.ownerOnly');
    expect(within(rowOf(BEA)).getByRole('button', { name: 'merge.confirm' })).toBeDisabled();
    fireEvent.click(within(rowOf(BEA)).getByRole('button', { name: 'merge.cancel' }));

    // Jana with Carl's account changes nobody's reading: allowed for editors (PO).
    fireEvent.click(within(rowOf(CARL)).getByRole('button', { name: 'persons.mergeAnyLabel Carl' }));
    fireEvent.click(within(rowOf(CARL)).getByRole('radio', { name: /Jana/ }));
    fireEvent.click(within(rowOf(CARL)).getByRole('radio', { name: 'merge.keepName Jana' }));
    fireEvent.click(within(rowOf(CARL)).getByRole('button', { name: 'merge.confirm' }));
    await waitFor(() => expect(serverPersons(api, sessionId).find((person) => person.id === 'p-jana')?.userId).toBe(CARL));
    expect(api.sessions.get(sessionId)!.updatedBy).toBe(ALEX);
  });

  it('shows the server refusal to an editor in the form when the prediction could not tell', async () => {
    const { api, sessionId } = setup({ as: ALEX, restricted: true });
    // An outdated copy without the audiences of hidden fields: only the server knows.
    renderDialog(api, { sessionId, permission: 'edit', owner: { id: OLGA, name: 'Olga' }, hiddenFieldAudiences: [] });
    await waitFor(() => expect(rowOf(BEA)).not.toBeNull());
    fireEvent.click(within(rowOf(BEA)).getByRole('button', { name: 'persons.mergeLabel Bea Berg Bea Berg' }));
    fireEvent.click(within(rowOf(BEA)).getByRole('button', { name: 'merge.confirm' }));
    expect(await within(rowOf(BEA)).findByRole('alert')).toHaveTextContent('merge.ownerOnly');
    expect(serverPersons(api, sessionId).find((person) => person.id === 'p-bea')?.userId).toBeUndefined();
    expect(rowOf(BEA).querySelector('[data-merge-form]')).not.toBeNull();
  });

  it('shows nothing of this to viewers', async () => {
    const { api, sessionId } = setup({ as: BEA });
    renderDialog(api, { sessionId, permission: 'view', owner: { id: OLGA, name: 'Olga' } });
    await screen.findByText(/shared\.ownedBy Olga/);
    expect(screen.queryByText('persons.title')).toBeNull();
    expect(api.requestsTo('GET', `/sessions/${sessionId}/members`)).toHaveLength(0);
  });

  it('reloads the overview copy after a share change, so the new account’s person is known', async () => {
    const { api, sessionId } = setup();
    renderDialog(api, { sessionId });
    await waitFor(() => expect(rowOf(CARL)).not.toBeNull());
    const loads = () => api.requestsTo('GET', `/sessions/${sessionId}`).length;
    const before = loads();
    // Removing Carl's share: the server takes his (unassigned) person away – here there is none, but the copy is reloaded.
    fireEvent.keyDown(screen.getByRole('button', { name: 'people.access Carl permission.view' }), { key: 'Enter' });
    await act(async () => {
      fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: /people\.remove/ }));
    });
    await waitFor(() => expect(loads()).toBe(before + 1));
  });
});
