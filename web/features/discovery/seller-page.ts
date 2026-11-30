'use client';
import { usePageRead } from '@/lib/page-speed/read';
import { followedSellerPageRead, sellerPageRead } from './reads';
import type { WatchDetail } from '@contracts/contracts-catalog/discovery';

/**
 * A shop's seller page is published under the business on some records and under the listing account on others.
 * Every link to a seller page asks Identity which one exists, so it never opens "This seller has no public page".
 * The one question always answers, so the page never makes a read it expects to be refused.
 * No answer, or no page under either, means no link.
 */
/** The watch states both ids, so one question names whichever has a page, the stated one first. */
export function useWatchSellerPage(seller: WatchDetail['seller']|undefined, enabled: boolean) {
  const stated=seller?.profile_id??(seller?.kind==='private'?seller.id:null);
  const account=stated&&seller?.id&&seller.id!==stated?seller.id:null;
  const found=usePageRead(stated&&account&&enabled?sellerPageRead(stated,account):null);
  // A kept answer is dropped when asking again fails.
  return account?found.isError?null:found.data??null:stated;
}

/** A follow keeps only the listing account, so the business is read from one of that account's watches on sale. */
export function useFollowedSellerPage(account: string) {
  const found=usePageRead(followedSellerPageRead(account));
  return found.isError?null:found.data??null;
}
