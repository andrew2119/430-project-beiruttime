'use client';
import { useQuery } from '@tanstack/react-query';
import { ButtonLink } from '@beirut-time/ui/foundation';
import { discoveryApi } from '@/features/discovery/api';
import { useWatchSellerPage } from '@/features/discovery/seller-page';
import { useLocale } from '@/shell/locale-context';
import { useCopy } from './components';

/**
 * A business has a public profile page when it has a watch on sale: the page may be published under the
 * listing account and not under the business record, so one of its watches says which accounts to ask.
 * No watch, no page or no answer means no link.
 */
export function BusinessProfileLink({ business }: { business: string }) {
  const t = useCopy(), locale = useLocale();
  const seller = useQuery({ queryKey: ['business', 'public', 'profile-seller', business], queryFn: async ({ signal }) => {
    const listing = (await discoveryApi.dealerListings(business, signal)).items[0];
    if (!listing) return null;
    const found = (await discoveryApi.detail(listing.id, signal)).seller;
    return found.profile_id === business ? found : null;
  }, retry: false });
  const page = useWatchSellerPage(seller.data ?? undefined, !!seller.data);
  return page ? <ButtonLink raised href={`/${locale}/sellers/${encodeURIComponent(page)}`}>{t.viewProfile}</ButtonLink> : null;
}
