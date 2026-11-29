'use client';
import { useQueries } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Select, type SelectMessages } from '@beirut-time/ui/foundation';
import { request } from '@/lib/api/client';
import { readNonSecretDraft, saveNonSecretDraft } from '@/shell/private-state';
import type { Session } from '@contracts/contracts-identity/accounts';
import { useSession } from './session';
import { useIdentityCopy } from './shared';

/** The value that stands for acting as yourself. Business values are organization ids. */
export const MYSELF = '';
/** A seller acts for a business only where that business lets them stock and publish watches. */
export const SELLING = ['business.stock.write', 'identity.listings.publish'] as const;
export type ActingChoice = { value: string; label: string };

const directory = '/api/web/v1/service-operations/v1/directory/businesses';
const draftKey = (scope: string) => `acting-for:${scope}`;

/** Organizations the signed-in person may act for with every named permission, in the order the session carries them. */
export function grantedOrganizations(session: Session | null, permissions: readonly string[]) {
  return session?.principal.organization_grants
    ?.filter(grant => permissions.every(permission => grant.permissions.includes(permission)))
    .map(grant => grant.organization_id) ?? [];
}

/**
 * Myself and each business the session carries, by name. Names come from the published directory;
 * a business that is not listed there yet reads "Business 1", "Business 2" and so on, never its id.
 */
export function useActingChoices(organizations: readonly string[], includeMyself = true): ActingChoice[] {
  const { t } = useIdentityCopy();
  const names = useQueries({ queries: organizations.map(id => ({
    queryKey: ['official-business', id],
    queryFn: ({ signal }: { signal: AbortSignal }) => request<{ display_name: string }>(`${directory}/${encodeURIComponent(id)}`, { signal }),
    retry: false, staleTime: 300_000,
  })) });
  return useMemo(() => [
    ...(includeMyself ? [{ value: MYSELF, label: t.myself }] : []),
    ...organizations.map((id, index) => ({ value: id, label: names[index]?.data?.display_name?.trim() || t.businessFallback.replace('{n}', String(index + 1)) })),
  ], [organizations, names, includeMyself, t]);
}

/**
 * The choice of who a form acts for, kept for this tab under one scope so it survives moving between
 * pages and a reload; a link that names a business wins over the kept choice and becomes it, and a choice
 * made on the page wins over both. With nothing kept,
 * a member of exactly one business starts on it; `first` starts a member of several on the first one too.
 * `personal` names the permission a person needs to act as themselves when they also hold a business.
 */
export function useActingFor(scope: string, permissions: readonly string[], linked?: string | null,
  { personal, first = false, myself: offered = true }: { personal?: string; first?: boolean; myself?: boolean } = {}) {
  const session = useSession();
  const owner = session?.access_fingerprint ?? null;
  const organizations = useMemo(() => grantedOrganizations(session, permissions), [session, permissions]);
  const myself = offered && (!personal || !organizations.length || !!session?.principal.permissions.includes(personal));
  const [picked, setPicked] = useState<string | null>(null);
  const kept = owner ? readNonSecretDraft(owner, draftKey(scope)) : null;
  const allowed = (choice: string | null | undefined): choice is string => (choice === MYSELF && myself) || (!!choice && organizations.includes(choice));
  const fallback = organizations.length === 1 || first || !myself ? organizations[0] ?? MYSELF : MYSELF;
  const value = allowed(picked) ? picked : allowed(linked) ? linked : allowed(kept) ? kept : fallback;
  const keep = (next: string) => {
    if (owner) { try { saveNonSecretDraft(owner, draftKey(scope), next); } catch { /* Keeping the choice is a convenience only. */ } }
  };
  useEffect(() => { if (picked === null && allowed(linked) && linked !== kept) keep(linked); });
  const choose = (next: string) => { setPicked(next); keep(next); };
  return { session, organizations, myself, value, choose };
}

/**
 * For a page that keeps its own choice (for example in its address): when nothing is chosen yet, nothing
 * was chosen before in this tab and the account belongs to exactly one business, start on that business,
 * once. Returns the choose function to hand the picker, which remembers an explicit choice of Myself.
 */
export function usePreselectOnly(scope: string, value: string, choose: (value: string) => void, organizations: readonly string[]) {
  const owner = useSession()?.access_fingerprint ?? null;
  const done = useRef(false), only = organizations.length === 1 ? organizations[0] : null;
  useEffect(() => {
    if (done.current || !owner) return;
    done.current = true;
    if (value === MYSELF && only && readNonSecretDraft(owner, draftKey(scope)) === null) choose(only);
  }, [value, only, choose, owner, scope]);
  return (next: string) => {
    if (owner) { try { saveNonSecretDraft(owner, draftKey(scope), next); } catch { /* Keeping the choice is a convenience only. */ } }
    choose(next);
  };
}

function messages(t: ReturnType<typeof useIdentityCopy>['t']): SelectMessages {
  return { placeholder: t.chooseBusiness, filter: t.pickerFilter, emptyTitle: t.pickerEmptyTitle, emptyBody: t.pickerEmptyBody, close: t.pickerClose,
    loading: t.pickerLoading, errorTitle: t.pickerErrorTitle, errorBody: t.pickerErrorBody, retry: t.retry };
}

/** The one picker. It is hidden when there is only one choice; on seller pages its label is "Selling as". */
export function ActingFor({ id, choices, value, onValueChange, selling = false, disabled }: {
  id?: string; choices: readonly ActingChoice[]; value: string; onValueChange: (value: string) => void;
  selling?: boolean; disabled?: boolean;
}) {
  const { t } = useIdentityCopy();
  if (choices.length < 2) return null;
  return <Select id={id} label={selling ? t.sellingAs : t.actingFor} value={value} onValueChange={onValueChange}
    options={choices} messages={{ ...messages(t), ...(choices[0]?.value === MYSELF ? { placeholder: t.myself } : {}) }} disabled={disabled}/>;
}

/** The name of the current choice, for sentences such as "This watch will be listed by ...". */
export function choiceLabel(choices: readonly ActingChoice[], value: string) {
  return choices.find(choice => choice.value === value)?.label ?? null;
}
