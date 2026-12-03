"use client";
import { labSignal } from "@/features/lab/signal";
import { PageControls, pagedRequest } from "./pagination";
import { accessDenied, PendingRecovery, CommandForm, useCommandSnapshot, usePendingCommands } from "./command-form";
import { ListingPossession } from "./possession";
import { useState } from "react";
import { useBusinessRead, reviewQueueRead } from "./reads";
import { Button, Card, formatDateTime } from "@beirut-time/ui/foundation";
import type { PrivateReview } from "@contracts/contracts-identity/businesses";
import { useAccessContext } from "@/shell/access-context";
import { useSession } from "@/features/identity/session";
import { businessRequest, businessFile } from "./transport";
import { DecisionHistory, type ReviewDetail } from "./history";
import { distinct, useReviewChoices, type ReviewChoices } from "./review-choices";
import { useLocale } from "@/shell/locale-context";
import { ApiError } from "@/lib/api/client";
import {
  BusinessEmpty,
  BusinessLoading,
  Feedback,
  Field,
  Select,
  text,
  useAction,
  useCopy,
  Workspace,
} from "./components";
const DECIDED: readonly string[] = ["approved", "rejected", "suspended"];
/** A decision is chosen from the menu; an empty menu is answered here, before any request. */
function chosen(state: string) {
  if (!state) throw new ApiError(422, "decision_required", "");
  return state;
}
export default function VerificationDesk() {
  const t = useCopy(),
    locale = useLocale(),
    access = useAccessContext(),
    session = useSession(),
    action = useAction(),
    [selected, setSelected] = useState("");
  const [page,setPage]=useState(1);
  // The revisions the coordinator saw when choosing; a later reload must not adopt newer ones for them.
  const [seen, setSeen] = useState<ReviewChoices["reviews"] | null>(null);
  const [historyDenial, setHistoryDenial] = useState<unknown>(null);
  const {busy, onPending, recovery} = usePendingCommands();
  const canAssign =
    session?.principal.permissions.includes("identity.private-seller.assign") ??
    false;
  const canReview =
    session?.principal.permissions.includes("identity.private-seller.review") ??
    false;
  const names = useReviewChoices(canAssign || canReview);
  // A pick-list stays as it was while a change waits for its answer.
  const choices = useCommandSnapshot(names.isError ? undefined : names.data, busy, access.fingerprint, accessDenied(names.error));
  const person = (name: string | undefined) => name?.trim() || t.unnamedPerson;
  const reviewers = distinct((choices?.reviewers ?? []).map(item => ({ value: item.reviewer_id, label: person(item.name) })));
  const waiting = distinct((choices?.waiting ?? []).map(item => ({ value: item.application_id,
    label: `${person(item.applicant_name)} · ${formatDateTime(item.submitted_at, locale)}` })));
  const reassignable = distinct((choices?.reviews ?? []).map(item => ({ value: item.review_id,
    label: `${person(item.applicant_name)} · ${person(item.reviewer_name)} · ${t[item.state]}` })));
  const query = useBusinessRead({
    read: reviewQueueRead(access.fingerprint,page),
    queryKey: ["business-v2", "reviews", access.fingerprint,page],
    queryFn: () =>
      pagedRequest<PrivateReview>("/v2/private-reviews",page),
    retry: false,
  });
  const reload = () => { void query.refetch(); if (canAssign || canReview) void names.refetch(); };
  const detail = useBusinessRead({
    queryKey: ["l02", "review", access.fingerprint, selected],
    queryFn: () =>
      businessRequest<ReviewDetail>(`/v2/private-reviews/${selected}`),
    enabled: !!selected,
    retry: false,
  });
  const evidence = useBusinessRead({
    queryKey: ["l02", "evidence", access.fingerprint, selected],
    queryFn: () =>
      businessRequest<{
        items: { id: string; kind: "identity" | "possession"; size: number }[];
      }>(`/v1/private-reviews/${selected}/evidence`),
    enabled: !!selected,
    retry: false,
  });
  // Losing access to the queue or the names closes the open record too.
  const listDenial = [query.error, names.error].find(accessDenied) ?? null;
  const refused = accessDenied(detail.error) || accessDenied(evidence.error) || !!historyDenial || !!listDenial;
  const currentDetail = useCommandSnapshot(detail.isError || evidence.isError ? undefined : detail.data, busy, access.fingerprint, refused);
  // A refused read or download also takes the applicants' names off the queue and the open record.
  const named = new Map((refused ? [] : (choices?.assigned ?? []).concat(choices?.reviews ?? [])).map(item => [item.review_id, item.applicant_name]));
  return (
    <Workspace title={t.reviewTitle} intro={t.reviewIntro}>
      <ListingPossession />
      <Card>
        <h2>{t.queue}</h2>
        <p>{t.reviewHelp}</p>
        {query.isPending ? (
          <BusinessLoading />
        ) : query.isError ? (
          <Feedback error={query.error} />
        ) : !query.data.items.length ? (
          <BusinessEmpty text={t.noReviews} />
        ) : (
          <ul className="business-queue">
            {query.data.items.map((review) => (
              <li key={review.id}>
                <div>
                  <strong><bdi>{person(named.get(review.id))}</bdi></strong>
                  <p>{t[review.state]}</p>
                </div>
                <Button raised variant="outline" disabled={busy} onClick={() => { if (!busy) { if (selected !== review.id) setHistoryDenial(null); setSelected(review.id); } }}>{t.open}</Button>
              </li>
            ))}
          </ul>
        )}
        <Button raised disabled={busy} onClick={() => { reload(); if (selected) { void detail.refetch(); void evidence.refetch(); } }}>{t.reload}</Button>
        {query.data && !query.isError && <PageControls answer={query.data} change={setPage} disabled={busy} />}
      </Card>
    {busy && !currentDetail ? <PendingRecovery hideReference recovery={recovery} onPending={onPending} refresh={() => void detail.refetch()} /> : null}
      {selected && (
        <Card >
          {!currentDetail && (detail.isError || evidence.isError || historyDenial || listDenial) ? (
            <>
              <Feedback error={historyDenial ?? (evidence.isError ? evidence.error : detail.isError ? detail.error : listDenial)} />
              <Button raised onClick={() => { reload(); void Promise.all([detail.refetch(), evidence.refetch()]).then(([record, files]) => {
                if (!record.isError && !files.isError) setHistoryDenial(null);
              }); }}>{t.retry}</Button>
            </>
          ) : !currentDetail ? (
            <BusinessLoading />
          ) : (
            <>
              <h2>
                <bdi>{person(named.get(selected))}</bdi>
              </h2>
              <h3>{t.evidence}</h3>
              <Feedback error={evidence.error} />
              {evidence.isError && <Button raised onClick={() => void evidence.refetch()}>{t.retry}</Button>}
              {evidence.isPending && <BusinessLoading />}
              {!evidence.isError && evidence.data?.items.length === 0 && <BusinessEmpty text={t.evidenceIncomplete} />}
              <ul className="business-queue">
                {!evidence.isError && evidence.data?.items.map((file) => (
                  <li key={file.id}>
                    <span>
                      {file.kind === "identity"
                        ? t.identityProof
                        : t.possessionProof}
                    </span>
                    <Button
                      raised
                      disabled={action.pending}
                      onClick={() =>
                        void action.run(async () => {
                          const blob = await businessFile(
                            `/v1/private-reviews/${selected}/files/${file.id}`,
                            session?.access_token ?? null,
                          ).catch((error: unknown) => {
                            if (accessDenied(error)) setHistoryDenial(error);
                            throw error;
                          });
                          const url = URL.createObjectURL(blob);
                          const anchor = document.createElement("a");
                          anchor.href = url;
                          anchor.download = "private-verification-evidence";
                          anchor.hidden = true;
                          document.body.append(anchor);
                          try {
                            anchor.click();
                          } finally {
                            anchor.remove();
                            // Allow the browser to admit the explicit download.
                            setTimeout(() => URL.revokeObjectURL(url), 1000);
                          }
                        }, false)
                      }
                    >
                      {t.download}
                    </Button>
                  </li>
                ))}
              </ul>
              {DECIDED.includes(currentDetail.state) && <>
                <h3>{t.outcome}</h3>
                <p>{t[currentDetail.state]}</p>
              </>}
              {/* A decided review can still be changed (an approval can be suspended); the form stays
                  mounted across re-reads so a refused answer and the typed reason survive a reload. */}
              <CommandForm
                hideReference
                key={`verdict:${selected}`}
                disabled={busy} onPending={onPending}
                onComplete={() => { labSignal('decision-recorded'); reload(); void detail.refetch(); }}
                submit={(data, operation) => operation.membership(`/v1/private-reviews/${selected}/verdict`, {
                  revision: currentDetail.revision,
                  application_revision: currentDetail.application_revision,
                  state: chosen(text(data, "state")), reason: text(data, "reason"),
                })}
              >
                <Select
                  name="state"
                  label={t.decision}
                  defaultValue=""
                  options={[{ value: "", label: t.chooseDecision }, ...(
                    ["correction", "approved", "rejected", "suspended"] as const
                  ).map((state) => ({ value: state, label: t[state] }))]}
                />
                <Field
                  name="reason"
                  label={t.reason}
                  minLength={5}
                  maxLength={500}
                />
              </CommandForm>
              <h3>{t.history}</h3>
              <DecisionHistory
                key={`history:${selected}:${currentDetail.revision}`}
                reviewId={selected}
                items={currentDetail.history}
                before={currentDetail.history_before_revision}
                total={currentDetail.history_total}
                onDenied={setHistoryDenial}
              />
            </>
          )}
        </Card>
      )}
      {canAssign && (
        <Card>
          <h2>{t.assign}</h2>
          {!choices && names.isError ? (
            <><Feedback error={names.error} /><Button raised onClick={() => void names.refetch()}>{t.retry}</Button></>
          ) : !choices ? (
            <BusinessLoading />
          ) : !busy && !waiting.length ? (
            <BusinessEmpty text={t.noWaitingApplications} />
          ) : !busy && !reviewers.length ? (
            <BusinessEmpty text={t.noReviewers} />
          ) : (
            <CommandForm hideReference disabled={busy} onPending={onPending}
              onComplete={reload}
              submit={(data, operation) => operation.membership("/v1/private-reviews", {
                application_id: text(data, "application"), reviewer_id: text(data, "reviewer"), reason: text(data, "reason"),
              })}>
              <Select name="application" label={t.application} options={waiting} />
              <Select name="reviewer" label={t.reviewer} options={reviewers} />
              <Field
                name="reason"
                label={t.reason}
                minLength={5}
                maxLength={500}
              />
            </CommandForm>
          )}
        </Card>
      )}
      {canAssign && choices && (
        <Card>
          <h2>{t.reassign}</h2>
          {!busy && !reassignable.length ? (
            <BusinessEmpty text={t.noReviewsToReassign} />
          ) : !busy && !reviewers.length ? (
            <BusinessEmpty text={t.noReviewers} />
          ) : (
            <CommandForm hideReference disabled={busy}
              // A released command, saved or refused, forgets the revisions seen for it, so a corrected attempt reads the current ones.
              onPending={(pending, id, operation) => { onPending(pending, id, operation); if (!pending) setSeen(null); }}
              onChange={(event) => { if ((event.target as unknown as { name?: string }).name === "review" || !seen) setSeen(choices.reviews); }}
              onComplete={() => { setSeen(null); setSelected(""); reload(); }}
              submit={(data, operation) => {
                const chosen = (seen ?? choices.reviews).find(item => item.review_id === text(data, "review"));
                if (!chosen) throw new ApiError(409, "stale_revision", "");
                return operation.membership(`/v1/private-reviews/${chosen.review_id}/reassign`, {
                  revision: chosen.revision, reviewer_id: text(data, "reviewer"), reason: text(data, "reason"),
                });
              }}>
              <Select name="review" label={t.reviewChoice} options={reassignable} />
              <Select name="reviewer" label={t.reviewer} options={reviewers} />
              <Field
                name="reason"
                label={t.reason}
                minLength={5}
                maxLength={500}
              />
            </CommandForm>
          )}
        </Card>
      )}
      <Feedback error={action.error} success={action.success} />
    </Workspace>
  );
}
