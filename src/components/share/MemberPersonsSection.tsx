/**
 * MemberPersonsSection — For editors in the share dialog (the owner has the
 * same lines in PeopleSection): the accounts with access and how each stands
 * among the persons of the plan, with „Hinzufügen“ and „Zusammenlegen …“
 * (wave 6, R5 – allowed for everyone who may edit; the server refuses a merge
 * that would change who reads a restricted field, and the form says so).
 * Used by: src/modules/planner/ShareDialog.tsx
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { UserAvatar } from '@/components/atoms/UserAvatar';
import type { PersonMergeEnv } from '@/lib/personMerge';
import { MemberPersonStatus } from './MemberPersonStatus';
import { ShareSection } from './ShareParts';

interface MemberPersonsSectionProps {
  /** Null while the plan or the accounts are loading. */
  env: PersonMergeEnv | null;
  /** Loading the plan or the accounts failed. */
  failed?: boolean;
}

export function MemberPersonsSection({ env, failed = false }: MemberPersonsSectionProps) {
  const { t } = useTranslation('share');
  const [mergeOpenFor, setMergeOpenFor] = useState<number | null>(null);

  return (
    <ShareSection title={t('persons.title')}>
      <p className="text-sm text-muted-foreground">{t('persons.intro')}</p>
      {!env ? (
        failed
          ? <p role="alert" className="text-sm text-destructive-text">{t('persons.loadFailed')}</p>
          : (
            <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              {t('persons.loading')}
            </p>
          )
      ) : (
        <ul aria-label={t('persons.listLabel')} className="divide-y" data-member-persons="">
          {env.members.map((member) => (
            <li key={member.id} className="py-2">
              <div className="flex items-center gap-3">
                <UserAvatar user={member} />
                <span className="min-w-0 flex-1 truncate text-sm font-medium">
                  {member.id === env.currentUserId ? t('people.you', { name: member.name }) : member.name}
                </span>
                {member.id === env.ownerId && <span className="shrink-0 px-2 text-sm text-muted-foreground">{t('permission.owner')}</span>}
              </div>
              <div className="mt-1 pl-11">
                <MemberPersonStatus
                  env={env}
                  member={member}
                  open={mergeOpenFor === member.id}
                  onOpenChange={(open) => setMergeOpenFor(open ? member.id : null)}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </ShareSection>
  );
}
