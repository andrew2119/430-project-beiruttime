'use client';
import { useRef } from 'react';
import { authenticatedRequest } from '@/features/identity/session';
import type { Quote, QuoteInput } from '@contracts/contracts-pricing/quotes';
import { money } from '@/features/pricing/money';
import { post, quoteBase, useQuoteCopy } from '@/features/pricing/quote-shared';
import { Figure } from '@beirut-time/ui/foundation';

/** One saved key per exact command, so trying again never repeats a decision. */
export function useStableKeys(){
 const keys=useRef(new Map<string,string>());
 return {
  stable(name:string){if(!keys.current.has(name))keys.current.set(name,crypto.randomUUID());return keys.current.get(name)!;},
  renew(name:string){keys.current.set(name,crypto.randomUUID());},
  clear(){keys.current.clear();},
 };
}
/** The exact fee preview for one offer price; an expired saved preview is asked for again. */
export async function offerPreview(subject_id:string,subject_revision:number,currency:QuoteInput['currency'],price_minor:number,keys:ReturnType<typeof useStableKeys>){
 const body:QuoteInput={subject_id,subject_revision,purpose:'offer',currency,price_minor,schedule_id:'usd-v2',source:'sample'};
 const token='preview:'+JSON.stringify(body),ask=()=>authenticatedRequest<Quote>(`${quoteBase}/quotes`,post(body,keys.stable(token)));
 const quote=await ask();
 if(Date.parse(quote.expires_at)>Date.now())return quote;
 keys.renew(token);return ask();
}
/** Records that the buyer saw these exact fees. */
export function reviewPreview(q:Quote,keys:ReturnType<typeof useStableKeys>){
 const review={subject_id:q.subject_id,subject_revision:q.subject_revision,purpose:q.purpose,currency:q.currency,price_minor:q.price_minor,schedule_id:q.schedule_id,source:q.source??'sample',quote_revision:q.revision,payable_minor:q.payable_minor};
 return authenticatedRequest(`${quoteBase}/quotes/${q.id}/review`,post(review,keys.stable('review:'+q.id)));
}
/** The buyer sees the price, the buyer fee and the total; only the seller side sees commission and net. */
export function Fees({quote,seller=false}:{quote:Quote;seller?:boolean}){
 const {locale,t}=useQuoteCopy();
 const rows=([['price_minor',t.price],['buyer_fee_minor',t.buyerFee],['payable_minor',t.total],['seller_commission_minor',t.commission],['seller_net_minor',t.net]] as const).filter(([field])=>seller||(field!=='seller_commission_minor'&&field!=='seller_net_minor'));
 return <dl className="l14-fees">{rows.map(([field,label])=><div key={field} className={field==='payable_minor'?'l14-total':undefined}><dt>{label}</dt><dd><Figure>{money(quote[field],quote.currency,locale)}</Figure></dd></div>)}</dl>;
}
