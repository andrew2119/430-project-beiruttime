import { ApiError } from '@/lib/api/client';
import type { OfficialBusiness } from '@contracts/contracts-identity/businesses';
import { pagedRequest } from './pagination';

/**
 * The one list of official businesses: Identity's public directory of active businesses.
 * The official businesses page shows it a page at a time. Official care and personalisation read
 * all of it, so a business that has not published its own details there is named, not left out.
 */
export const officialPath = '/v2/businesses';
export type Offer = 'servicing' | 'customization';

/** Every active official business, read to the last page four pages at a time. */
export async function officialBusinesses(signal: AbortSignal): Promise<OfficialBusiness[]> {
  const read = (page: number) => pagedRequest<OfficialBusiness>(officialPath, page, false, signal);
  const first = await read(1), pages = [first];
  const { total, page_size: pageSize } = first;
  const rest = Array.from({ length: Math.max(0, Math.ceil(total / pageSize) - 1) }, (_, index) => index + 2);
  for (let start = 0; start < rest.length; start += 4)
    pages.push(...await Promise.all(rest.slice(start, start + 4).map(read)));
  const businesses = pages.flatMap(page => {
    if (page.total !== total || page.items.length !== Math.min(pageSize, total - (page.page - 1) * pageSize))
      throw new ApiError(503, 'unavailable', '');
    return page.items;
  });
  if (new Set(businesses.map(business => business.id)).size !== businesses.length)
    throw new ApiError(503, 'unavailable', '');
  return businesses;
}

/** Who offers care or customization according to the official list. Only a brand customizes. */
export function offering(businesses: readonly OfficialBusiness[], offer: Offer) {
  return businesses.filter(business => business.capabilities.includes(offer)
    && (offer !== 'customization' || business.kind === 'brand'));
}
