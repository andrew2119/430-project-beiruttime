import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';
import type { ChangeReview, ChangeOperation } from '@contracts/contracts-catalog/job-changes/v1';

export const jobChangeRoot='/api/web/v1/catalog/v1';
const owner=(organization:string)=>`?organization_id=${encodeURIComponent(organization)}`;

export const changeOperationRead=definePageRead({
 key:(fingerprint:string,organization:string,operation:string)=>['job-change-operation',fingerprint,organization,operation],warm:'open-only',fresh:0,
 ask:(signal,fingerprint,organization,operation)=>authenticatedRequest<ChangeOperation>(`${jobChangeRoot}/job-change-operations/${encodeURIComponent(operation)}${owner(organization)}`,{signal,accessFingerprint:fingerprint}),
});
/** The operation is part of the question: an acceptance review is never reused for a new request. */
export const changeReviewRead=definePageRead({
 key:(fingerprint:string,organization:string,subject:string,operation:string)=>['job-change-review',fingerprint,organization,subject,operation],warm:'open-only',fresh:0,
 ask:(signal,fingerprint,organization,subject)=>authenticatedRequest<ChangeReview>(`${jobChangeRoot}/jobs/${encodeURIComponent(subject)}/change-review${owner(organization)}`,{signal,accessFingerprint:fingerprint}),
});
