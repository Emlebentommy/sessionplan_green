/**
 * Profile pictures and fonts in the settings, against the fake API:
 * uploading (with the crop dialog), removing, the admin removal in the
 * people list, the PT Sans choice in "Darstellung" with the organisation
 * default, and the default font in "Branding". Decoding and encoding need a
 * real browser; `src/lib/imageResize.ts` is mocked here (see imageResize.test.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { toast } from 'sonner';
import { AuthProvider } from '@/contexts/AuthContext';
import { LibraryProvider } from '@/contexts/LibraryContext';
import SettingsPage from '@/pages/SettingsPage';
import { AppShell } from '@/components/layout/AppShell';
import { setCsrfToken } from '@/lib/api/client';
import { AvatarImageError, type CropView } from '@/lib/imageResize';
import type { Branding } from '@/lib/api/types';
import { getPrefs, resetPrefs } from '@/lib/userPrefsStore';
import { createFakeApi, type FakeApi, type FakeUserSeed } from './fake-api';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options && Object.keys(options).length > 0 ? `${key} ${Object.values(options).join(' ')}` : key,
  }),
  initReactI18next: { type: '3rdParty', init: () => {} },
}));

vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const imaging = vi.hoisted(() => ({
  decodeImage: vi.fn(),
  createAvatarBlob: vi.fn(),
  close: vi.fn(),
}));
vi.mock('@/lib/imageResize', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/imageResize')>()),
  decodeImage: imaging.decodeImage,
  createAvatarBlob: imaging.createAvatarBlob,
}));

// Radix radio groups measure themselves; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

const EMPTY_LIBRARY = { v: 1, seededLocale: 'de', blocks: [], templates: [] };
const urlApi = URL as unknown as { createObjectURL?: unknown; revokeObjectURL?: unknown };
const originalUrlApi = { createObjectURL: urlApi.createObjectURL, revokeObjectURL: urlApi.revokeObjectURL };

const setup = (users: FakeUserSeed[], branding: Partial<Branding> = {}) => {
  const api = createFakeApi({ users: users.map((user) => ({ library: EMPTY_LIBRARY, ...user })), branding });
  setCsrfToken(api.loginAs(1));
  api.install();
  return api;
};

const renderSettings = (api: FakeApi, entry: string) => {
  const router = createMemoryRouter([{ path: '/settings/:tab?', element: <SettingsPage /> }], { initialEntries: [entry] });
  render(
    <AuthProvider initialState={api.authState()}>
      <LibraryProvider>
        <RouterProvider router={router} />
      </LibraryProvider>
    </AuthProvider>,
  );
};

const chooseFile = (file: File) => fireEvent.change(screen.getByTestId('avatar-file-input'), { target: { files: [file] } });
const photo = () => new File([new Uint8Array(2048)], 'urlaub.jpg', { type: 'image/jpeg' });
const encoded = () => new Blob([new Uint8Array(900)], { type: 'image/webp' });

beforeEach(() => {
  imaging.decodeImage.mockResolvedValue({ source: {}, width: 800, height: 600, close: imaging.close });
  imaging.createAvatarBlob.mockResolvedValue(encoded());
  Object.assign(urlApi, { createObjectURL: vi.fn(() => 'blob:preview'), revokeObjectURL: vi.fn() });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
  imaging.decodeImage.mockReset();
  imaging.createAvatarBlob.mockReset();
  imaging.close.mockReset();
  Object.assign(urlApi, originalUrlApi);
  setCsrfToken(null);
  resetPrefs();
});

describe('profile picture', () => {
  it('crops, uploads and shows the new picture; the dialog can be used by keyboard', async () => {
    const api = setup([{ name: 'Olga Weber' }]);
    renderSettings(api, '/settings/profile');
    expect(await screen.findByRole('img', { name: 'avatar.placeholder' })).toHaveTextContent('OW');

    chooseFile(photo());
    const dialog = within(await screen.findByRole('dialog', { name: 'avatar.crop.title' }));
    expect(imaging.decodeImage).toHaveBeenCalledWith(expect.any(File));
    const stage = dialog.getByRole('group', { name: 'avatar.crop.stage' });
    expect(stage).toHaveAccessibleDescription('avatar.crop.keyboardHint');
    expect(stage.querySelector('img')).toHaveAttribute('src', 'blob:preview');

    // Zoom in with the slider and the keyboard, move with the arrow keys.
    fireEvent.change(dialog.getByLabelText('avatar.crop.zoom'), { target: { value: '2' } });
    fireEvent.keyDown(stage, { key: '+' });
    fireEvent.keyDown(stage, { key: 'ArrowLeft', shiftKey: true });
    fireEvent.click(dialog.getByRole('button', { name: 'avatar.crop.apply' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('avatar.saved'));
    const view = imaging.createAvatarBlob.mock.calls[0][1] as CropView;
    expect(view.zoom).toBe(2.25);
    // ArrowLeft moves the picture right: the square shows more of the left side.
    expect(view.x).toBeLessThan(400);
    expect(view.y).toBe(300);

    const upload = api.requestsTo('POST', '/me/avatar')[0];
    expect(upload.headers.get('X-CSRF-Token')).toBe(api.csrfToken);
    const sent = (upload.body as FormData).get('file') as File;
    expect(sent.type).toBe('image/webp');
    expect(sent.name).toBe('avatar.webp');

    expect(screen.queryByRole('dialog', { name: 'avatar.crop.title' })).toBeNull();
    const picture = screen.getByRole('img', { name: 'avatar.current' });
    expect(picture.querySelector('img')).toHaveAttribute('src', api.users.get(1)!.avatarUrl!);
    expect(screen.getByRole('button', { name: 'avatar.change' })).toBeInTheDocument();
    expect(imaging.close).toHaveBeenCalled();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:preview');
  });

  it('explains pictures the browser cannot open, without opening the dialog', async () => {
    imaging.decodeImage.mockRejectedValue(new AvatarImageError('decodeFailed'));
    const api = setup([{ name: 'Olga' }]);
    renderSettings(api, '/settings/profile');
    await screen.findByRole('button', { name: 'avatar.choose' });

    chooseFile(new File(['x'], 'bild.heic', { type: 'image/heic' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('avatar.errors.decodeFailed 20');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(api.requestsTo('POST', '/me/avatar')).toHaveLength(0);
  });

  it('keeps the dialog open with the reason when the server refuses the picture', async () => {
    const api = setup([{ name: 'Olga' }]);
    imaging.createAvatarBlob.mockResolvedValue(new Blob(['<svg/>'], { type: 'image/svg+xml' }));
    renderSettings(api, '/settings/profile');
    await screen.findByRole('button', { name: 'avatar.choose' });

    chooseFile(photo());
    const dialog = within(await screen.findByRole('dialog', { name: 'avatar.crop.title' }));
    fireEvent.click(dialog.getByRole('button', { name: 'avatar.crop.apply' }));
    expect(await dialog.findByRole('alert')).toHaveTextContent('Erlaubt sind nur PNG-, JPEG- und WebP-Bilder.');
    expect(api.users.get(1)!.avatarUrl).toBeNull();

    fireEvent.click(dialog.getByRole('button', { name: 'avatar.crop.cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(imaging.close).toHaveBeenCalled();
  });

  it('removes the picture after asking', async () => {
    const api = setup([{ name: 'Olga Weber' }]);
    api.setAvatar(1);
    renderSettings(api, '/settings/profile');
    await screen.findByRole('img', { name: 'avatar.current' });

    fireEvent.click(screen.getByRole('button', { name: 'avatar.remove' }));
    const confirm = within(await screen.findByRole('alertdialog'));
    expect(confirm.getByText('avatar.removeConfirm.title')).toBeInTheDocument();
    fireEvent.click(confirm.getByRole('button', { name: 'avatar.remove' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('avatar.removed'));
    expect(api.requestsTo('DELETE', '/me/avatar')).toHaveLength(1);
    expect(screen.getByRole('img', { name: 'avatar.placeholder' })).toHaveTextContent('OW');
    expect(screen.queryByRole('button', { name: 'avatar.remove' })).toBeNull();
  });

  it('shows the picture in the account menu of the app shell', async () => {
    const api = setup([{ name: 'Olga Weber' }]);
    const url = api.setAvatar(1)!;
    const router = createMemoryRouter([{ path: '/', element: <AppShell><p>Inhalt</p></AppShell> }]);
    render(
      <AuthProvider initialState={api.authState()}>
        <RouterProvider router={router} />
      </AuthProvider>,
    );
    const trigger = screen.getByRole('button', { name: 'account.menu Olga Weber' });
    expect(trigger.querySelector('img')).toHaveAttribute('src', url);
  });
});

describe('admin: people list', () => {
  const openMenu = (label: string) => {
    fireEvent.keyDown(screen.getByRole('button', { name: label }), { key: 'Enter' });
    return within(screen.getByRole('menu'));
  };

  it('shows pictures and lets admins remove one after asking', async () => {
    const api = setup([{ name: 'Ada', role: 'admin' }, { name: 'Bea' }, { name: 'Carl' }]);
    const beaUrl = api.setAvatar(2)!;
    renderSettings(api, '/settings/users');
    const list = within(await screen.findByRole('list', { name: 'users.listLabel' }));
    const beaRow = list.getByText('Bea').closest('li')!;
    expect(beaRow.querySelector('img')).toHaveAttribute('src', beaUrl);

    expect(openMenu('users.actions Carl').queryByRole('menuitem', { name: 'avatar.admin.remove' })).toBeNull();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });

    fireEvent.click(openMenu('users.actions Bea').getByRole('menuitem', { name: 'avatar.admin.remove' }));
    const confirm = within(await screen.findByRole('alertdialog'));
    expect(confirm.getByText('avatar.admin.removeTitle Bea')).toBeInTheDocument();
    fireEvent.click(confirm.getByRole('button', { name: 'avatar.admin.remove' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('avatar.admin.removed Bea'));
    expect(api.requestsTo('DELETE', '/admin/users/2/avatar')).toHaveLength(1);
    expect(api.users.get(2)!.avatarUrl).toBeNull();
    expect(list.getByText('Bea').closest('li')!.querySelector('img')).toBeNull();
  });
});

describe('fonts', () => {
  it('offers PT Sans in "Darstellung" and stores the choice', async () => {
    const api = setup([{ name: 'Olga' }]);
    renderSettings(api, '/settings/design');
    const ptsans = await screen.findByRole('radio', { name: /design\.fontFamily\.ptsans/ });
    expect(screen.getByRole('radio', { name: /design\.fontFamily\.archivo/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: /design\.fontFamily\.archivo/ })).toHaveTextContent('design.fontFamily.builtInDefault');

    fireEvent.click(ptsans);
    expect(getPrefs().design?.fontFamily).toBe('ptsans');
    expect(ptsans).toHaveAttribute('aria-checked', 'true');
    // Choosing the default again removes the personal choice.
    fireEvent.click(screen.getByRole('radio', { name: /design\.fontFamily\.archivo/ }));
    expect(getPrefs().design?.fontFamily).toBeUndefined();
  });

  it('uses the organisation font as default and marks it', async () => {
    const api = setup([{ name: 'Olga' }], { fontFamily: 'ptsans' });
    renderSettings(api, '/settings/design');
    const ptsans = await screen.findByRole('radio', { name: /design\.fontFamily\.ptsans/ });
    expect(ptsans).toHaveAttribute('aria-checked', 'true');
    expect(ptsans).toHaveTextContent('design.fontFamily.organisationDefault');
    expect(screen.getByRole('radiogroup', { name: 'design.fontFamily.label' })).toHaveAccessibleDescription('design.fontFamily.organisationHint');

    fireEvent.click(screen.getByRole('radio', { name: /design\.fontFamily\.system/ }));
    expect(getPrefs().design?.fontFamily).toBe('system');
    fireEvent.click(screen.getByRole('radio', { name: /design\.fontFamily\.ptsans/ }));
    expect(getPrefs().design?.fontFamily).toBeUndefined();
  });

  it('lets admins set the default font in the branding, with preview', async () => {
    const api = setup([{ name: 'Ada', role: 'admin' }]);
    renderSettings(api, '/settings/branding');
    const ptsans = await screen.findByRole('radio', { name: /design\.fontFamily\.ptsans/ });
    expect(screen.getByRole('radiogroup', { name: 'branding.fontFamily.label' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'common.save' })).toBeDisabled();

    fireEvent.click(ptsans);
    expect(document.querySelector<HTMLElement>('[aria-hidden="true"][style*="font-family"]')?.style.fontFamily).toMatch(/PT Sans/);
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => expect(api.branding.fontFamily).toBe('ptsans'));
    expect(toast.success).toHaveBeenCalledWith('branding.saved');

    // The built-in font is stored as null.
    fireEvent.click(screen.getByRole('radio', { name: /design\.fontFamily\.archivo/ }));
    fireEvent.click(screen.getByRole('button', { name: 'common.save' }));
    await waitFor(() => expect(api.branding.fontFamily).toBeNull());
  });
});
