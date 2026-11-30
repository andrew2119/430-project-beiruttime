import { ApiError, request } from '@/lib/api/client';
import type { OfficialBusiness } from '@contracts/contracts-identity/businesses';
import type { Page } from '@contracts/contracts-identity/businesses/workspace_v2';

/**
 * The one list of official businesses: Identity's public directory of active businesses.
 * The official businesses page shows it a page at a time. Official care and personalisation read
 * all of it, so a business that has not published its own details there is named, not left out.
 */
export const officialPath = '/v2/businesses';
const pageSize = 25;
export type Offer = 'servicing' | 'customization';

async function officialPage(signal: AbortSignal, page: number) {
  const answer = await request<Page<OfficialBusiness>>(`/api/web/v1/identity${officialPath}?page=${page}&page_size=${pageSize}`, { signal });
  if (!Array.isArray(answer.items) || answer.items.length > pageSize || answer.page !== page || answer.page_size !== pageSize
    || !Number.isSafeInteger(answer.total) || answer.total < 0) throw new ApiError(503, 'unavailable', '');
  return answer;
}

/** Every active official business, read to the last page four pages at a time. */
export async function officialBusinesses(signal: AbortSignal): Promise<OfficialBusiness[]> {
  const first = await officialPage(signal, 1), pages = [first];
  const rest = Array.from({ length: Math.max(0, Math.ceil(first.total / pageSize) - 1) }, (_, index) => index + 2);
  for (let start = 0; start < rest.length; start += 4)
    pages.push(...await Promise.all(rest.slice(start, start + 4).map(page => officialPage(signal, page))));
  return [...new Map(pages.flatMap(page => page.items).map(business => [business.id, business])).values()];
}

/** Who offers care or customization according to the official list. Only a brand customizes. */
export function offering(businesses: readonly OfficialBusiness[], offer: Offer) {
  return businesses.filter(business => business.capabilities.includes(offer)
    && (offer !== 'customization' || business.kind === 'brand'));
}
