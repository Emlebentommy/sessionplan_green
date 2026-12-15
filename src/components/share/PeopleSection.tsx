/**
 * PeopleSection — The owner's list of people a session is shared with:
 * add someone (search, choose view or edit), change their permission or
 * revoke it. The owner is listed first.
 * Used by: src/modules/planner/ShareDialog.tsx
 */
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import type { SessionSharing } from '@/hooks/useSessionSharing';
import type { SharePermission, User } from '@/lib/api/types';
import { UserAvatar } from '@/components/atoms/UserAvatar';
import { PermissionMenu, ShareSection } from './ShareParts';
import { UserSearchField } from './UserSearchField';

interface PeopleSectionProps {
  sharing: SessionSharing;
  /** The owner, i.e. the logged-in person. */
  owner: Pick<User, 'id' | 'name' | 'email' | 'avatarUrl'> | null;
}

export function PeopleSection({ sharing, owner }: PeopleSectionProps) {
  const { t } = useTranslation('share');
  const [newPermission, setNewPermission] = useState<SharePermission>('view');
  const { shares } = sharing;

  const unavailable = useMemo(() => {
    const notes = new Map<number, string>(shares.map((share) => [share.user.id, t('people.hasAccess')]));
    if (owner) notes.set(owner.id, t('people.isOwner'));
    return notes;
  }, [shares, owner, t]);

  return (
    <ShareSection title={t('people.title')}>
      <UserSearchField
        label={t('people.add')}
        placeholder={t('search.placeholder')}
        unavailable={unavailable}
        onPick={(user) => void sharing.addShare(user, newPermission)}
        addon={(
          <PermissionMenu
            value={newPermission}
            onChange={setNewPermission}
            label={t('people.newPermission', { permission: t(`permission.${newPermission}`) })}
          />
        )}
      />
      <ul aria-label={t('people.listLabel')} className="divide-y">
        {owner && (
          <li className="flex items-center gap-3 py-2">
            <UserAvatar user={owner} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{t('people.you', { name: owner.name })}</span>
              <span className="block truncate text-xs text-muted-foreground">{owner.email}</span>
            </span>
            <span className="shrink-0 px-2 text-sm text-muted-foreground">{t('permission.owner')}</span>
          </li>
        )}
        {shares.map((share) => {
          const pending = sharing.isPending(share.user.id);
          const permission = t(`permission.${share.permission}`);
          return (
            <li key={share.user.id} className="flex items-center gap-3 py-2" aria-busy={pending || undefined}>
              <UserAvatar user={share.user} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">{share.user.name}</span>
                <span className="block truncate text-xs text-muted-foreground">{share.user.email}</span>
              </span>
              {pending && (
                <span className="shrink-0 text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span className="sr-only">{t('people.saving')}</span>
                </span>
              )}
              <PermissionMenu
                value={share.permission}
                onChange={(next) => void sharing.changePermission(share.user.id, next)}
                onRemove={() => void sharing.removeShare(share.user.id)}
                label={t('people.access', { name: share.user.name, permission })}
              />
            </li>
          );
        })}
      </ul>
      {shares.length === 0 && <p className="text-sm text-muted-foreground">{t('people.empty')}</p>}
    </ShareSection>
  );
}
