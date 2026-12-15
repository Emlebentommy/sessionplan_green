import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { UserAvatar } from '@/components/atoms/UserAvatar';
import { AVATAR_COLORS, avatarColor, safeAvatarUrl, userInitials } from '@/lib/userAvatar';

afterEach(() => cleanup());

const URL_1 = '/api/users/7/avatar?v=0123456789abcdef';
const URL_2 = '/api/users/7/avatar?v=fedcba9876543210';

describe('userInitials', () => {
  it('takes the first letters of the first and the last word', () => {
    expect(userInitials('Anna Maria Berg')).toBe('AB');
    expect(userInitials('  olga  ')).toBe('O');
    expect(userInitials('Łukasz Żak')).toBe('ŁŻ');
    expect(userInitials('')).toBe('?');
  });
});

describe('avatarColor', () => {
  it('is stable per ID and varies between neighbours', () => {
    expect(avatarColor(3)).toBe(avatarColor(3));
    expect(avatarColor(3)).not.toBe(avatarColor(4));
    expect(avatarColor(3 + AVATAR_COLORS.length)).toBe(avatarColor(3));
    expect(AVATAR_COLORS).toContain(avatarColor('Olga'));
    expect(avatarColor('Olga')).toBe(avatarColor('Olga'));
  });
});

describe('safeAvatarUrl', () => {
  it('accepts only the own avatar endpoint', () => {
    expect(safeAvatarUrl(URL_1)).toBe(URL_1);
    expect(safeAvatarUrl('/api/users/7/avatar')).toBe('/api/users/7/avatar');
    for (const bad of [
      'https://evil.example/api/users/7/avatar?v=1',
      '//evil.example/api/users/7/avatar',
      '/api/users/7/avatar?v=1&x=<script>',
      'javascript:alert(1)',
      'data:image/png;base64,AAAA',
      '/api/sessions/abc/attachments/x',
      null,
      undefined,
      42,
    ]) {
      expect(safeAvatarUrl(bad), String(bad)).toBeNull();
    }
  });
});

describe('UserAvatar', () => {
  it('shows the initials on a colour when there is no picture (decorative by default)', () => {
    const { container } = render(<UserAvatar user={{ id: 7, name: 'Olga Weber', avatarUrl: null }} />);
    const avatar = container.firstElementChild as HTMLElement;
    expect(avatar).toHaveAttribute('aria-hidden', 'true');
    expect(avatar).toHaveAttribute('data-avatar', 'initials');
    expect(avatar).toHaveTextContent('OW');
    expect(avatar.style.backgroundColor).not.toBe('');
    expect(container.querySelector('img')).toBeNull();
  });

  it('lays the picture over the initials and falls back to them when it fails to load', () => {
    const { container, rerender } = render(<UserAvatar user={{ id: 7, name: 'Olga Weber', avatarUrl: URL_1 }} />);
    const img = container.querySelector('img')!;
    expect(img).toHaveAttribute('src', URL_1);
    expect(img).toHaveAttribute('alt', '');
    expect(img).toHaveAttribute('loading', 'lazy');
    expect(container.firstElementChild).toHaveAttribute('data-avatar', 'image');

    fireEvent.error(img);
    expect(container.querySelector('img')).toBeNull();
    expect(container.firstElementChild).toHaveAttribute('data-avatar', 'initials');
    expect(container.firstElementChild).toHaveTextContent('OW');

    // A new version is tried again.
    rerender(<UserAvatar user={{ id: 7, name: 'Olga Weber', avatarUrl: URL_2 }} />);
    expect(container.querySelector('img')).toHaveAttribute('src', URL_2);
  });

  it('never loads a foreign URL', () => {
    const { container } = render(<UserAvatar user={{ id: 7, name: 'Olga', avatarUrl: 'https://tracker.example/pixel.gif' }} />);
    expect(container.querySelector('img')).toBeNull();
  });

  it('is an image with the name (or a given label) when it stands alone', () => {
    render(<UserAvatar user={{ id: 7, name: 'Olga Weber', avatarUrl: URL_1 }} decorative={false} />);
    expect(screen.getByRole('img', { name: 'Olga Weber' })).toBeInTheDocument();
    cleanup();
    render(<UserAvatar user={{ id: 7, name: 'Olga Weber' }} decorative={false} label="Dein Profilbild" size="xl" />);
    expect(screen.getByRole('img', { name: 'Dein Profilbild' })).toHaveClass('h-24');
  });
});
