import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';
import { scopedHref } from '../listing-editor/api';
import type { Page } from '@contracts/contracts-catalog/listings/v1';

/** One page of the seller's own listings, newest first. */
export const ownListingsRead = definePageRead({
  key:(fingerprint:string,organization:string,before:string)=>['listing-lifecycle-own.v1',fingerprint,organization,before],
  ask:(signal:AbortSignal,fingerprint:string,organization:string,before:string)=>authenticatedRequest<Page>(
    scopedHref(`/api/web/v1/catalog/v1/seller/listings${before?`?before=${encodeURIComponent(before)}`:''}`,organization||null),
    {signal,accessFingerprint:fingerprint}),
  warm:'open-only',fresh:0,
});
