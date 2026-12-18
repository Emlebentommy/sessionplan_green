/**
 * MergePersonForm — „Zusammenlegen“ (wave 6, R5): a person of the plan
 * without account comes to stand for an account with access; the entry that
 * already belongs to the account (usually the one added automatically) is
 * merged into it, with its assignments.
 *
 * Works from both sides:
 * - `fixed.kind === 'account'` (share dialog): „Wer aus den Mitwirkenden ist
 *   {{account}}?“ – a radio list of the persons without account, same name first;
 * - `fixed.kind === 'person'` („Mitwirkende“ row menu): „Wer ist „{{name}}“?“ –
 *   a radio list of the accounts with access, same name first, with the
 *   address for the owner; none is chosen beforehand (accounts name
 *   themselves – a same-name account is a hint, never a default).
 *
 * Shows a name choice when the names differ and a preview of what happens
 * (src/lib/personAccounts.ts `linkPreview`): entries merged into it, team,
 * restricted fields the account gains or loses (owner). When the merge
 * would change who reads a restricted field, someone who is not the owner
 * sees why only the owner can do it, and cannot confirm; any refusal of the
 * server shows in the form, which stays open. Escape cancels the form only
 * (`data-inline-form`; the share dialog keeps itself open for it).
 * Used by: MemberPersonStatus (share dialog) and the merge view of „Mitwirkende“ (src/modules/tools/people/MergeView.tsx).
 */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { PersonAvatar } from '@/components/atoms/PersonAvatar';
import { UserAvatar } from '@/components/atoms/UserAvatar';
import { findTeam, getTeams, normalizePersonName } from '@/lib/people';
import {
  accountCandidates,
  linkPreview,
  memberPersonStatus,
  personAccount,
  personAssignmentCount,
  type PersonLinkErrorCode,
} from '@/lib/personAccounts';
import type { MergeMember, PersonMergeEnv } from '@/lib/personMerge';
import { cn } from '@/lib/utils';
import type { Person } from '@/types/workshop';

export type MergeFixed = { kind: 'account'; member: MergeMember } | { kind: 'person'; personId: string };

interface MergePersonFormProps {
  env: PersonMergeEnv;
  fixed: MergeFixed;
  /** Merged (the caller showed its message); the form can close. */
  onDone(): void;
  onCancel(): void;
  /** Show the title above the question (inline); a dialog shows its own. */
  showTitle?: boolean;
  className?: string;
}

interface MergeOption {
  key: string;
  personId: string;
  userId: number;
  /** The survivor's name now and the account's name. */
  personName: string;
  accountName: string;
  sameName: boolean;
  avatar: ReactNode;
  label: string;
  details: string[];
}

const ERROR_KEYS: Record<PersonLinkErrorCode, string> = {
  unknown_person: 'merge.unknownPerson',
  linked_elsewhere: 'merge.linkedElsewhere',
  malformed_persons: 'merge.malformed',
};

export function MergePersonForm({ env, fixed, onDone, onCancel, showTitle = true, className }: MergePersonFormProps) {
  const { t } = useTranslation('share');
  const id = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const errorRef = useRef<HTMLParagraphElement | null>(null);
  const mountedRef = useRef(true);
  useEffect(() => () => {
    mountedRef.current = false;
  }, []);

  const { plan } = env;
  const persons = useMemo(() => (Array.isArray(plan.persons) ? plan.persons : []), [plan.persons]);
  const teams = useMemo(() => getTeams(plan), [plan]);

  // The fixed person must (still) be without account; a linked one has nothing to merge.
  const fixedPerson: Person | null = fixed.kind === 'person'
    ? persons.find((person) => person?.id === fixed.personId && personAccount(person) === null) ?? null
    : null;

  const options = useMemo<MergeOption[]>(() => {
    if (fixed.kind === 'account') {
      const { member } = fixed;
      const status = memberPersonStatus(persons, member);
      return status.candidates.map((person) => {
        const team = findTeam(teams, person.teamId);
        return {
          key: `p:${person.id}`,
          personId: person.id,
          userId: member.id,
          personName: person.name,
          accountName: member.name,
          sameName: status.suggestions.includes(person),
          avatar: <PersonAvatar name={person.name} color={person.color} size="sm" title="" />,
          label: person.name,
          details: [...(team ? [team.name] : []), t('merge.assignments', { count: personAssignmentCount(plan, person.id) })],
        };
      });
    }
    if (!fixedPerson) return [];
    return accountCandidates(persons, fixedPerson, env.members).map(({ member, linked, sameName }) => ({
      key: `u:${member.id}`,
      personId: fixedPerson.id,
      userId: member.id,
      personName: fixedPerson.name,
      accountName: member.name,
      sameName,
      avatar: <UserAvatar user={member} size="sm" />,
      label: member.id === env.currentUserId ? t('merge.you', { name: member.name }) : member.name,
      // Accounts choose their names: the address (known to the owner) tells same-name ones apart.
      details: [...(member.email ? [member.email] : []), ...(linked ? [t('merge.alreadyListed', { name: linked.name })] : [])],
    }));
  }, [fixed, fixedPerson, persons, teams, plan, env.members, env.currentUserId, t]);

  // Nothing is chosen by accident: an account is never chosen beforehand (anyone with the
  // edit link can give their account any name), a person only when exactly one has the
  // account's name (the account itself – with its address – is fixed above the question).
  const [selectedKey, setSelectedKey] = useState<string | null>(() => {
    if (fixed.kind === 'person') return null;
    const same = options.filter((option) => option.sameName);
    return same.length === 1 ? same[0].key : null;
  });
  const selected = options.find((option) => option.key === selectedKey) ?? null;
  const [nameChoice, setNameChoice] = useState<'keep' | 'account'>('keep');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const accountName = selected ? normalizePersonName(selected.accountName) : '';
  const namesDiffer = !!selected && accountName !== '' && accountName !== selected.personName;
  const useAccountName = namesDiffer && nameChoice === 'account';

  const preview = useMemo(() => (selected
    ? linkPreview(plan, { personId: selected.personId, userId: selected.userId, accountName: selected.accountName, useAccountName }, env.ownerId, env.hiddenAudiences)
    : null), [selected, plan, useAccountName, env.ownerId, env.hiddenAudiences]);
  const ownerOnly = !!preview && !env.isOwner && preview.readersChange;
  const canConfirm = !!selected && !!preview && preview.error === null && !ownerOnly && !busy;

  // Opening the form moves the focus to the chosen (or first) choice.
  useEffect(() => {
    const root = rootRef.current;
    const radio = root?.querySelector<HTMLInputElement>('input[type="radio"]:checked') ?? root?.querySelector<HTMLInputElement>('input[type="radio"]');
    (radio ?? root?.querySelector<HTMLElement>('button'))?.focus();
  }, []);

  const confirm = async () => {
    if (!selected || !canConfirm) return;
    setBusy(true);
    setError(null);
    const feedback = await env.link({
      userId: selected.userId,
      personId: selected.personId,
      useAccountName,
      personName: useAccountName ? accountName : selected.personName,
      accountName: selected.accountName,
    });
    if (!mountedRef.current) return;
    setBusy(false);
    if (feedback.ok) {
      onDone();
      return;
    }
    setError(feedback.message ?? null);
    // The refusal is read out; the focus stays where it was (the button).
    window.setTimeout(() => errorRef.current?.scrollIntoView?.({ block: 'nearest' }), 0);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return;
    // Only the form closes (the share dialog stays open for `data-inline-form`).
    event.stopPropagation();
    onCancel();
  };

  const question = fixed.kind === 'account'
    ? t('merge.question', { account: fixed.member.name })
    : t('merge.questionPerson', { name: fixedPerson?.name ?? '' });
  const title = fixed.kind === 'account' ? t('merge.title') : t('merge.titleAccount');
  const emptyText = fixed.kind === 'account' ? t('merge.none') : t('merge.noAccounts');
  const previewLines: string[] = [];
  // A refused merge promises nothing: no preview next to the reason.
  if (preview && preview.error === null && selected && !ownerOnly) {
    for (const absorbed of preview.absorbed) {
      previewLines.push(t('merge.absorb', { name: absorbed.name, count: absorbed.assignments }));
    }
    if (preview.teamAdopted) previewLines.push(t('merge.teamAfter', { team: preview.teamAdopted }));
    for (const team of preview.teamsDropped) previewLines.push(t('merge.teamDropped', { team, account: selected.accountName }));
    // Only the owner sees every field; for anyone else a change of readers is refused anyway.
    if (env.isOwner && preview.widened.length > 0) {
      previewLines.push(t('merge.widen', { account: selected.accountName, fields: preview.widened.map((name) => `„${name}“`).join(', ') }));
    }
    if (env.isOwner && preview.narrowed.length > 0) {
      previewLines.push(t('merge.narrow', { account: selected.accountName, fields: preview.narrowed.map((name) => `„${name}“`).join(', ') }));
    }
  }
  const blockedText = preview?.error ? t(ERROR_KEYS[preview.error]) : ownerOnly ? t('merge.ownerOnly') : null;
  const shownError = error ?? blockedText;

  return (
    <div
      ref={rootRef}
      role="group"
      aria-labelledby={`${id}-question`}
      data-inline-form=""
      data-merge-form={fixed.kind}
      // min-w-0: inside a dialog's grid, long account lines truncate instead of widening the form.
      className={cn('min-w-0 space-y-3 rounded-md border bg-muted/30 p-3 text-sm', className)}
      onKeyDown={handleKeyDown}
    >
      {showTitle && <p className="font-semibold">{title}</p>}
      <div className="space-y-1">
        <p id={`${id}-question`} className="font-medium">{question}</p>
        {fixed.kind === 'person' && <p className="text-xs text-muted-foreground">{t('merge.questionPersonHint')}</p>}
      </div>
      {options.length === 0 ? (
        <p className="text-muted-foreground">{emptyText}</p>
      ) : (
        <div role="radiogroup" aria-labelledby={`${id}-question`} className="space-y-1" data-merge-options="">
          {options.map((option) => {
            const checked = option.key === selectedKey;
            return (
              <label
                key={option.key}
                className={cn(
                  'flex cursor-pointer items-center gap-2 rounded-md border px-2 py-1.5',
                  '[@media(pointer:coarse)]:min-h-11',
                  'has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring',
                  checked ? 'border-primary bg-primary/10' : 'border-transparent hover:bg-accent',
                )}
                data-merge-option={option.key}
              >
                <input
                  type="radio"
                  name={`${id}-choice`}
                  value={option.key}
                  checked={checked}
                  disabled={busy}
                  onChange={() => {
                    setSelectedKey(option.key);
                    setNameChoice('keep');
                    setError(null);
                  }}
                  className="h-4 w-4 shrink-0 accent-[hsl(var(--primary))]"
                />
                <span className="shrink-0" aria-hidden="true">{option.avatar}</span>
                <span className="min-w-0 flex-1">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="truncate font-medium">{option.label}</span>
                    {option.sameName && (
                      <span className="shrink-0 rounded-full border px-1.5 text-[11px] leading-4 text-muted-foreground" data-same-name="">
                        {t('merge.sameName')}
                      </span>
                    )}
                  </span>
                  {option.details.length > 0 && (
                    <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{option.details.join(' · ')}</span>
                  )}
                </span>
              </label>
            );
          })}
        </div>
      )}

      {selected && namesDiffer && (
        <div role="radiogroup" aria-labelledby={`${id}-name`} className="space-y-1" data-merge-name-choice="">
          <p id={`${id}-name`} className="text-xs font-medium text-muted-foreground">{t('merge.nameLabel')}</p>
          {(['keep', 'account'] as const).map((choice) => (
            <label key={choice} className="flex cursor-pointer items-center gap-2 [@media(pointer:coarse)]:min-h-11">
              <input
                type="radio"
                name={`${id}-name`}
                value={choice}
                checked={nameChoice === choice}
                disabled={busy}
                onChange={() => setNameChoice(choice)}
                className="h-4 w-4 shrink-0 accent-[hsl(var(--primary))]"
              />
              <span>{choice === 'keep' ? t('merge.keepName', { name: selected.personName }) : t('merge.accountName', { name: accountName })}</span>
            </label>
          ))}
        </div>
      )}

      {options.length > 0 && <p className="text-xs text-muted-foreground">{t('merge.explain')}</p>}
      {previewLines.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-xs" data-merge-preview="">
          {previewLines.map((line) => <li key={line}>{line}</li>)}
        </ul>
      )}
      {shownError && (
        <p ref={errorRef} role="alert" className="text-sm text-destructive-text" data-merge-error="">{shownError}</p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>{t('merge.cancel')}</Button>
        {options.length > 0 && (
          <Button type="button" size="sm" className="gap-2" disabled={!canConfirm} aria-busy={busy || undefined} onClick={() => void confirm()}>
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {t('merge.confirm')}
          </Button>
        )}
      </div>
    </div>
  );
}
