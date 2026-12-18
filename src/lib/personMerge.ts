/**
 * personMerge — What the „Zusammenlegen“ UI (wave 6, R5) needs, wherever it
 * is shown: the share dialog (planner and session overview) and the
 * „Mitwirkende“ row menu. The operation itself runs on the server
 * (`POST /api/sessions/{id}/persons/link`); the planner sends it through
 * `useWorkshop().linkPersonToAccount` (one undo step), the overview directly.
 * The preview comes from src/lib/personAccounts.ts.
 * Used by: src/components/share/MergePersonForm.tsx, MemberPersonStatus.tsx,
 * src/modules/planner/ShareDialog.tsx, WorkshopPlanner.
 */
import type { TFunction } from 'i18next';
import { isApiError } from '@/lib/api/client';
import type { AvatarUrl } from '@/lib/api/types';
import type { LinkSessionPersonResult } from '@/lib/api/sessions';
import type { FieldVisibility, WorkshopData } from '@/types/workshop';
import { describeShareError } from '@/hooks/useSessionSharing';

/** An account with access to the session (owner or share). */
export interface MergeMember {
  id: number;
  name: string;
  avatarUrl?: AvatarUrl;
  /** Known to the owner only: accounts choose their names, the address tells them apart. */
  email?: string;
}

/** One link request: merge `personId` with account `userId`, or (without `personId`) add a person for it. */
export interface PersonLinkRequest {
  userId: number;
  personId?: string;
  useAccountName?: boolean;
  /** For the messages: the person's name afterwards and the account's name. */
  personName: string;
  accountName: string;
}

/** Done (the caller showed its toast), or why not (shown in the form). */
export type PersonLinkFeedback = { ok: true; message?: undefined } | { ok: false; message: string };

export interface PersonMergeEnv {
  /** The plan as the caller sees it (an editor's without the fields hidden from them). */
  plan: WorkshopData;
  /** Accounts with access, owner first. */
  members: readonly MergeMember[];
  ownerId: number | null;
  /** The logged-in person ("(du)" in the account list). */
  currentUserId: number | null;
  /** The caller owns the session: reads every field, so the preview names the restricted fields that change. */
  isOwner: boolean;
  /** Audiences of the fields hidden from an editor (SessionDetail.hiddenFieldAudiences), for predicting a refusal. */
  hiddenAudiences: readonly FieldVisibility[];
  /** Runs the request; resolves once it is done or failed. */
  link(request: PersonLinkRequest): Promise<PersonLinkFeedback>;
}

/** The confirmation after a link request: added, merged/linked, or nothing to do. */
export const personLinkSuccessMessage = (
  request: PersonLinkRequest,
  result: Pick<LinkSessionPersonResult, 'person' | 'changed'> | null,
  t: TFunction<'share'>,
): string => {
  const person = result?.person.name || request.personName;
  if (request.personId === undefined) return t('persons.added', { name: person });
  return t(result && !result.changed ? 'merge.unchanged' : 'merge.done', { person, account: request.accountName });
};

/** The text shown when a request failed without a more specific reason. */
export const personLinkFailedText = (request: PersonLinkRequest, t: TFunction<'share'>): string =>
  (request.personId === undefined ? t('merge.addFailed', { name: request.accountName }) : t('merge.failed'));

/**
 * The sentence for a refused or failed link request. The server's 422
 * messages are German and ready to show; a refusal because of restricted
 * fields uses the UI language.
 */
export const personLinkErrorMessage = (error: unknown, t: TFunction<'share'>, failedText: string): string => {
  if (isApiError(error)) {
    if (error.code === 'visibility_owner_only') return t('merge.ownerOnly');
    if (error.code === 'validation') {
      const message = error.fields?.personId ?? error.fields?.userId;
      if (message) return message;
    }
  }
  const reason = describeShareError(error, t);
  return reason ? `${failedText} ${reason}` : failedText;
};
