'use client';
import { useQuery } from '@tanstack/react-query';
import { request } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { exactMoney } from '../discovery/url-state';
import en from '../discovery/en.json';
import ar from '../discovery/ar.json';

export type CloseResult={status:'not_closed'|'no_sale'|'allocation_pending'|'allocation_denied'|'closed'|'ended_legacy_review';reason?:string|null;closing_minor?:number|null;currency?:string|null;winner?:string|null};

/** One cache entry per auction result, so every part of a watch page shares a single read of it. */
export const auctionResultKey=(auctionId:string)=>['auction','public','fixed-end-result',auctionId] as const;
/** Reads an auction's fixed-end result; every reader of it goes through here with {@link auctionResultKey}. */
export const readAuctionResult=(auctionId:string,signal?:AbortSignal)=>request<CloseResult>(`/api/web/v1/auction/v1/auctions/${encodeURIComponent(auctionId)}/fixed-end-result`,{signal});

/** The closing price of a won auction. Without a winner the retained figure is only the opening price or an unmet bid. */
function closingPrice(result:CloseResult,locale:'en'|'ar'):string|null {
  const minor=result.closing_minor;
  if(typeof minor!=='number'||!Number.isSafeInteger(minor)||minor<0||result.currency!=='USD')return null;
  return exactMoney(`${Math.floor(minor/100)}.${String(minor%100).padStart(2,'0')}`,'USD',locale);
}

/** What an ended auction came to: sold, no sale, or still being decided. */
export default function AuctionOutcome({auctionId}:{auctionId:string}) {
  const locale=useLocale(),t=locale==='ar'?ar:en;
  const query=useQuery({queryKey:auctionResultKey(auctionId),retry:false,queryFn:({signal})=>readAuctionResult(auctionId,signal),
    refetchInterval:current=>current.state.data?.status==='closed'||current.state.data?.status==='no_sale'?false:10000});
  const result=query.data;
  if(!result)return <p role="status" className="discovery-help">{query.isError?t.outcomeUnavailable:t.outcomeLoading}</p>;
  const price=closingPrice(result,locale);
  const [title,body]=result.status==='closed'?[t.outcomeSold,price&&t.outcomeSoldBody.replace('{price}',price)]
    :result.status==='no_sale'?[t.outcomeNoSale,result.reason==='no_bids'?t.outcomeNoBids:result.reason==='reserve_not_met'?t.outcomeReserve:null]
    :result.status==='allocation_pending'?[t.outcomeWon,price&&t.outcomeWonBody.replace('{price}',price)]
    :result.status==='not_closed'?[t.outcomePending,null]
    :[t.outcomeReview,null];
  return <div role="status" className="live-auction-outcome"><p><strong>{title}</strong></p>{body&&<p>{body}</p>}</div>;
}
