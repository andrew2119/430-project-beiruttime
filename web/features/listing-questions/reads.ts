import { request } from '@/lib/api/client';
import { authenticatedRequest } from '@/features/identity/session';
import { definePageRead } from '@/lib/page-speed/definition';
import type { ListingQuestions } from '@contracts/contracts-comms/listing-questions';

export const questionsBase = '/api/web/v1/communications/v1/listing-questions/';
/** A listing's questions, page by page; a signed-in reader sees their own as well. */
export const questionsRead = definePageRead({
  key: (listing: string, page: number, signedIn: boolean) => ['listing-questions.v1', listing, page, signedIn],
  ask: (signal, listing: string, page: number, signedIn: boolean) =>
    (signedIn ? authenticatedRequest<ListingQuestions> : request<ListingQuestions>)(`${questionsBase}${encodeURIComponent(listing)}?page=${page}`, {signal}),
  warm: 'open-only',
  fresh: 0,
});
