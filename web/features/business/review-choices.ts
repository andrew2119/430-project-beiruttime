'use client';
import type { PrivateReview } from '@contracts/contracts-identity/businesses';
import { useAccessContext } from '@/shell/access-context';
import { useBusinessRead } from './reads';
import { businessRequest } from './transport';

export type ReviewerChoice = { reviewer_id: string; name: string };
export type ReviewChoices = {
  assigned: { review_id: string; applicant_name: string }[];
  waiting: { application_id: string; applicant_name: string; submitted_at: string }[];
  reviews: { review_id: string; revision: number; state: PrivateReview['state']; reviewer_id: string; applicant_name: string; reviewer_name: string }[];
  reviewers: ReviewerChoice[];
};

/** People who share a name stay distinguishable in a pick-list. */
export function distinct(options: { value: string; label: string }[]) {
  const used = new Set<string>();
  return options.map(option => {
    // A numbered label can itself be somebody's name, so count on until the label is free.
    let label = option.label;
    for (let count = 2; used.has(label); count += 1) label = `${option.label} (${count})`;
    used.add(label);
    return label === option.label ? option : { ...option, label };
  });
}

/** Names and pick-lists for the verification desk, so nobody types or reads a reference. */
export function useReviewChoices(enabled: boolean) {
  const access = useAccessContext();
  return useBusinessRead({
    queryKey: ['business-v2', 'review-choices', access.fingerprint],
    queryFn: () => businessRequest<ReviewChoices>('/v2/private-review-choices'),
    enabled, retry: false,
  });
}
