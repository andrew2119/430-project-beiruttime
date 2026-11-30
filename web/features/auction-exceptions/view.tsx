'use client';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { copy } from './copy';
import './view.css';

/** Operators change no bids here: retracting a ceiling or removing a bid would change bids other people placed.
 * The only exceptions are the seller's own cancel and end-early of an auction nobody has bid on. */
export default function AuctionExceptions() {
  const locale = useLocale();
  const t = copy[locale];
  return <PageFrame><PageHeader title={t.title} lead={t.intro}/><PageBody><div className="bt-auction-exceptions">
    <p>{t.refused}</p>
    <p>{t.seller} <a href={`/${locale}/seller/auctions`}>{t.sellerLink}</a>.</p>
    <p>{t.support} <a href={`/${locale}/inbox`}>{t.supportLink}</a>.</p>
  </div></PageBody></PageFrame>;
}
