/**
 * MemberPersonStatus — Under an account in the share dialog: how it stands
 * among the persons of the plan („Mitwirkende“, wave 6) and what can be done.
 *
 * | Account                          | Shown                                             | Actions                        |
 * |----------------------------------|---------------------------------------------------|--------------------------------|
 * | a person without account has the same name | „„Anna“ steht schon ohne Konto bei den Mitwirkenden.“ | „Zusammenlegen …“ (primary) |
 * | linked, same name                | nothing                                           | „Zusammenlegen …“ if persons without account exist |
 * | linked, other name               | „Bei den Mitwirkenden als „…““                    | same                           |
 * | not linked                       | „Nicht bei den Mitwirkenden“                      | „Hinzufügen“, „Zusammenlegen …“ |
 *
 * „Zusammenlegen …“ opens {@link MergePersonForm} inline under the row (no
 * nested dialog; works in the phone drawer); afterwards the focus returns to
 * the button. Same name = case, diacritics and spaces ignored.
 * Used by: PeopleSection (owner), MemberPersonsSection (editors).
 */
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/primitives/button';
import { memberPersonStatus } from '@/lib/personAccounts';
import type { MergeMember, PersonMergeEnv } from '@/lib/personMerge';
import { MergePersonForm } from './MergePersonForm';

interface MemberPersonStatusProps {
  env: PersonMergeEnv;
  member: MergeMember;
  /** The form of this account is open (one at a time per list). */
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The access is not confirmed yet (a share on its way): nothing to do yet. */
  disabled?: boolean;
}

export function MemberPersonStatus({ env, member, open, onOpenChange, disabled = false }: MemberPersonStatusProps) {
  const { t } = useTranslation('share');
  const id = useId();
  const mergeButtonRef = useRef<HTMLButtonElement | null>(null);
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const persons = Array.isArray(env.plan.persons) ? env.plan.persons : [];
  const status = memberPersonStatus(persons, member);
  const suggestion = status.suggestions[0] ?? null;

  let text: string | null = null;
  if (suggestion) text = t('persons.suggest', { person: suggestion.name });
  else if (!status.linked) text = t('persons.missing');
  else if (status.linked.name !== member.name) text = t('persons.as', { name: status.linked.name });

  const canMerge = status.candidates.length > 0;
  const canAdd = !status.linked;
  if (!text && !canMerge && !canAdd) return null;

  const close = () => {
    onOpenChange(false);
    // Back to where the form was opened.
    window.setTimeout(() => mergeButtonRef.current?.focus(), 0);
  };

  const add = async () => {
    if (adding) return;
    setAdding(true);
    setAddError(null);
    const feedback = await env.link({ userId: member.id, personName: member.name, accountName: member.name });
    setAdding(false);
    if (!feedback.ok) setAddError(feedback.message ?? null);
  };

  return (
    <div className="space-y-2" data-member-person={member.id}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {text && <p id={`${id}-status`} className="min-w-0 flex-1 text-xs text-muted-foreground" data-member-person-status="">{text}</p>}
        <div className="ml-auto flex shrink-0 flex-wrap gap-2">
          {canAdd && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2 text-xs"
              disabled={disabled || adding || open}
              aria-busy={adding || undefined}
              aria-label={t('persons.addLabel', { name: member.name })}
              onClick={() => void add()}
            >
              {adding && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {t('persons.add')}
            </Button>
          )}
          {canMerge && !open && (
            <Button
              ref={mergeButtonRef}
              type="button"
              variant={suggestion ? 'default' : 'ghost'}
              size="sm"
              className="h-7 px-2 text-xs"
              disabled={disabled || adding}
              aria-label={suggestion
                ? t('persons.mergeLabel', { person: suggestion.name, account: member.name })
                : t('persons.mergeAnyLabel', { account: member.name })}
              aria-describedby={text ? `${id}-status` : undefined}
              aria-expanded={false}
              onClick={() => {
                setAddError(null);
                onOpenChange(true);
              }}
            >
              {t('persons.merge')}
            </Button>
          )}
        </div>
      </div>
      {addError && <p role="alert" className="text-xs text-destructive-text">{addError}</p>}
      {open && (
        <MergePersonForm
          env={env}
          fixed={{ kind: 'account', member }}
          onDone={close}
          onCancel={close}
        />
      )}
    </div>
  );
}
