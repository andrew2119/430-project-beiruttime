'use client';
import { useState } from 'react';
import { useBusinessRead } from './reads';
import { Button, ButtonLink, Card, Input, State, formatNumber } from '@beirut-time/ui/foundation';
import type { Page } from '@contracts/contracts-identity/businesses/workspace_v2';
import type { PossessionStep } from '@/features/identity/possession-view';
import { useAccessContext } from '@/shell/access-context';
import { authenticatedRequest, useSession } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { BusinessNote } from '@/shell/business-name';
import { businessFile, businessRequest } from './transport';
import { PageControls } from './pagination';
import { BusinessEmpty, BusinessLoading, Feedback, Select, text, useAction, useCopy } from './components';
import { accessDenied, PendingRecovery, CommandForm, useCommandSnapshot, usePendingCommands, type PendingChange } from './command-form';

/** A submitted possession proof still waiting for a decision. */
export type PossessionWaiting = {
  listing_id: string; watch_id: string; listing_revision: number; revision: number;
  seller_id: string; seller_name: string | null; reviewer_id: string | null; reviewer_name: string | null; waiting_since: string;
};
export type PossessionTitle = { id: string; revision: number; status: string; watch_id: string; brand: string | null; model: string | null; reference: string | null };
export type PossessionReview = PossessionStep & {
  seller_id: string; seller_name: string | null; reviewer_id: string | null; reviewer_name: string | null;
  can_assign: boolean; can_assign_self: boolean; can_decide: boolean; evidence_available: boolean;
};
export const reviewPath = (listing: string) => `/v1/listing-reviews/${encodeURIComponent(listing)}`;
const titlesPath = (ids: string[]) => `/api/web/v1/catalog/v1/operator/possession-listings?ids=${ids.map(encodeURIComponent).join(',')}`;
const when = (value: string, locale: string) => Number.isNaN(Date.parse(value)) ? value
  : new Date(value).toLocaleString(locale, { timeZone: 'Asia/Beirut', dateStyle: 'medium', timeStyle: 'short' });
// A reviewer may suspend an approved proof; a waiting proof gets the first decision.
const VERDICTS = { pending: ['approved', 'correction', 'rejected'], approved: ['suspended'] } as const;

export function PossessionReviewControls({ review, refresh, onPending, onDenied }: { review: PossessionReview; refresh: () => void; onPending?: PendingChange; onDenied?: (error: unknown) => void }) {
  const t = useCopy(), locale = useLocale(), session = useSession(), action = useAction();
  const {busy, onPending: setBusy} = usePendingCommands(!onPending);
  const pending: PendingChange = (value, operationId, operation) => {setBusy(value, operationId, operation);onPending?.(value, operationId, operation);};
  const self = session?.principal.actor.subject_id;
  const path = reviewPath(review.listing_id);
  const verdicts = VERDICTS[review.state as keyof typeof VERDICTS] ?? [];
  return <Card>
    <p>{t[review.state as 'pending'] ?? review.state} · {t.revision} {formatNumber(review.revision, locale)}</p>
    <p>{t.possessionSeller}: <bdi>{review.seller_name ?? review.seller_id}</bdi> · {t.listingRevision} {formatNumber(review.listing_revision, locale)}</p>
    <BusinessNote name={review.seller_name} />
    {review.submitted_at && <p>{t.waitingSince}: <time dateTime={review.submitted_at}>{when(review.submitted_at, locale)}</time></p>}
    <p>{t.assignedTo}: {review.reviewer_id ? <bdi>{review.reviewer_name ?? review.reviewer_id}</bdi> : t.notAssigned}</p>
    {review.can_assign && <CommandForm disabled={busy} onPending={pending} onComplete={refresh} submit={(data, operation) => {
      const reviewer = text(data, 'assignee') === 'self' ? self : text(data, 'reviewer');
      if (!reviewer) throw new ApiError(422, 'reviewer_required', '');
      return operation.membership(`${path}/assignment`, {revision: review.revision, reviewer_id: reviewer});
    }}>
      <Select name="assignee" label={t.assignReviewer} options={[
        ...(review.can_assign_self && self ? [{value: 'self', label: t.assignToMe}] : []), {value: 'other', label: t.assignOther},
      ]} />
      <Input name="reviewer" label={t.reviewer} hint={t.reviewerHint} />
    </CommandForm>}
    {review.can_decide && <>
      {review.evidence_available ? <Button disabled={action.pending} onClick={() => void action.run(async () => {
        try {
          const blob = await businessFile(`${path}/photo`, session?.access_token ?? null);
          const url = URL.createObjectURL(blob), link = document.createElement('a');
          link.href = url; link.download = 'private-watch-photo.png'; link.click(); URL.revokeObjectURL(url);
        } catch (error) { if (accessDenied(error)) onDenied?.(error); throw error; }
      }, false)}>{t.openEvidence}</Button> : <State title={t.evidenceIncomplete} body={t.noAuthority} />}
      {verdicts.length > 0 && <CommandForm disabled={busy} onPending={pending} onComplete={refresh} submit={(data, operation) => operation.membership(`${path}/decision`, {
        revision: review.revision, assignment_revision: review.assignment_revision, verdict: text(data, 'verdict'), reason: text(data, 'reason'),
      })}><Select name="verdict" label={t.decision} options={verdicts.map(value => ({value, label: t[value]}))} />
        <Input name="reason" label={t.reason} hint={t.reasonHint} required /></CommandForm>}
    </>}
    {!review.can_assign && !review.can_decide && <State title={t.pending} body={t.noAuthority} />}
    <Feedback error={action.error} />
  </Card>;
}

/** The operator desk list of listings waiting for a possession decision, oldest first. */
export function ListingPossession() {
  const t = useCopy(), locale = useLocale(), access = useAccessContext();
  const [selection, setSelection] = useState<string | null>(null), [page, setPage] = useState(1);
  const {busy, onPending: setBusy, recovery} = usePendingCommands();
  const [denial, setDenial] = useState<unknown>(null);
  const queue = useBusinessRead({queryKey: ['business-v2', 'possession-queue', access.fingerprint, page],
    queryFn: () => businessRequest<Page<PossessionWaiting>>(`/v1/listing-reviews?page=${page}&page_size=25`), retry: false});
  const ids = queue.data && !queue.isError ? queue.data.items.map(item => item.listing_id) : [];
  const titles = useBusinessRead({queryKey: ['business-v2', 'possession-titles', access.fingerprint, ids.join(',')],
    queryFn: () => authenticatedRequest<{items: PossessionTitle[]}>(titlesPath(ids)), enabled: ids.length > 0, retry: false});
  const review = useBusinessRead({queryKey: ['business-v2', 'possession-review', access.fingerprint, selection],
    queryFn: () => businessRequest<PossessionReview>(`${reviewPath(selection!)}/review`), enabled: !!selection, retry: false});
  if (!denial && accessDenied(review.error)) setDenial(review.error);
  const denied = !!denial || accessDenied(queue.error);
  const current = useCommandSnapshot(review.isError || denied ? undefined : review.data, busy, access.fingerprint, denied);
  const named = new Map((titles.data && !titles.isError ? titles.data.items : []).map(item => [item.id, item]));
  const reload = () => {void queue.refetch();if (selection) void review.refetch();};
  return <Card><h2 id="possession-queue">{t.possessionQueue}</h2><p>{t.possessionQueueHelp}</p>
    {queue.isPending ? <BusinessLoading /> : queue.isError ? <><Feedback error={queue.error} /><Button onClick={() => void queue.refetch()}>{t.retry}</Button></>
      : !queue.data.items.length ? <BusinessEmpty text={t.noPossessionWaiting} /> : <>
        <ol className="business-list">{queue.data.items.map(item => {
          const title = named.get(item.listing_id);
          return <li key={item.listing_id}>
            <p><strong>{title ? [title.brand, title.model].filter(Boolean).join(' ') || t.untitledListing : t.untitledListing}</strong>
              {title?.reference && <> · <bdi>{title.reference}</bdi></>}</p>
            <p>{t.possessionSeller}: <bdi>{item.seller_name ?? item.seller_id}</bdi> · {t.listingRevision} {formatNumber(item.listing_revision, locale)}</p>
            <BusinessNote name={item.seller_name} />
            <p>{t.waitingSince}: <time dateTime={item.waiting_since}>{when(item.waiting_since, locale)}</time></p>
            <p>{t.assignedTo}: {item.reviewer_id ? <bdi>{item.reviewer_name ?? item.reviewer_id}</bdi> : t.notAssigned}</p>
            <Button disabled={busy} onClick={() => {setDenial(null);setSelection(item.listing_id);}}>{t.open}</Button>
          </li>;
        })}</ol>
        {titles.isError && <p role="status">{t.titlesUnavailable}</p>}
        <PageControls answer={queue.data} change={setPage} disabled={busy} />
      </>}
    {selection && review.isPending && <BusinessLoading />}
    <Feedback error={denial ?? review.error} />
    {busy && !current ? <PendingRecovery recovery={recovery} onPending={setBusy} refresh={reload} /> : null}
    {current && <PossessionReviewControls key={`${access.fingerprint}:${current.listing_id}:${current.revision}`} review={current} onDenied={setDenial} onPending={setBusy} refresh={reload} />}
  </Card>;
}

/** Sellers prove possession from their own listing; this points them there. */
export function SellerPossession() {
  const t = useCopy(), locale = useLocale();
  return <Card><h2>{t.listingProof}</h2>
    <State title={t.sellerPossessionTitle} body={t.sellerPossessionBody}>
      <ButtonLink href={`/${locale}/seller/verification#possession`}>{t.openPossessionProof}</ButtonLink>
    </State>
  </Card>;
}
