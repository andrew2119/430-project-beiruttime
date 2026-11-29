import { request, ApiError } from '@/lib/api/client';
import { authenticatedRequest } from '@/features/identity/session';
import { exactMoney } from '../discovery/url-state';
import type { QuoteInput } from '@contracts/contracts-pricing/quotes';
export const auctionBase = '/api/web/v1/auction/v1';
export type ScheduleReview={starts:import('@/gateway/beirut-time').BeirutInstant;ends:import('@/gateway/beirut-time').BeirutInstant};
export const reviewSchedule=(starts:string,ends:string,owner:string,signal?:AbortSignal)=>authenticatedRequest<ScheduleReview>('/api/web/v2/auction-schedules',{method:'POST',accessFingerprint:owner,signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({starts_local:starts,ends_local:ends,review_only:true})});
import type { AuctionSnapshot, AuctionOutcome as Outcome } from '@contracts/contracts-auction/core';
export type { AuctionOutcome as Outcome } from '@contracts/contracts-auction/core';
export type Auction = AuctionSnapshot & {mode?:'bidding'|'listing_edit_pending'|'first_bid_pending'|'prebid_pending'|'prebid_reserved'|'closed_no_sale'|'closed_winner'|'cancellation_pending'|'cancelled'};
/** The one sale mode in which the auction accepts bids and maximums; a read that names no mode is in it. */
export const takesBids=(lot:Pick<Auction,'mode'>)=>(lot.mode??'bidding')==='bidding';
// Mode/end-version are an explicit v2 projection; strict v1 DTOs intentionally omit them.
async function readCurrent<T>(suffix:string,signal?:AbortSignal):Promise<T>{
  try{return await request<T>(`/api/web/v1/auction/v2/auctions${suffix}`,{signal});}
  catch(error){if(!(error instanceof ApiError)||error.status!==404||signal?.aborted)throw error;
    return request<T>(`${auctionBase}/auctions${suffix}`,{signal});}
}
export const readAuction = async (id:string, signal?:AbortSignal) => {
  const lot=await readCurrent<Auction>(`/${encodeURIComponent(id)}`,signal);
  if(lot.currency!=='USD')throw new ApiError(409,'legacy_currency_review','');
  return lot;
};
export const readLots = async (listingId?:string, signal?:AbortSignal) => {
  const result=await readCurrent<{items:Auction[]}>(listingId?`?listing_id=${encodeURIComponent(listingId)}`:'',signal);
  return {...result,items:result.items.filter(lot=>lot.currency==='USD')};
};
/** The largest page the auction list serves; it has no cursor, so a full page may leave older auctions out. */
const LIST_LIMIT=100;
/** The most recently added auctions, as many as the list serves; `full` says older ones may be missing. */
export const readRecentLots = async (signal?:AbortSignal) => {
  const result=await readCurrent<{items:Auction[]}>(`?limit=${LIST_LIMIT}`,signal);
  return {...result,full:result.items.length>=LIST_LIMIT,items:result.items.filter(lot=>lot.currency==='USD')};
};
// Keep the exact logical command and key during uncertain reconciliation.
export async function command(path:string, body:unknown, key:string, signal?:AbortSignal, accessFingerprint?:string):Promise<Outcome> {
  try {
    const schedule=(path==='/auctions'||path.startsWith('/auctions?'))&&!!body&&typeof body==='object'&&'starts_local' in body;
    const destination=schedule?`/api/web/v2/auction-schedules${path.includes('?')?path.slice(path.indexOf('?')):''}`:`${auctionBase}${path}`;
    return await authenticatedRequest<Outcome>(destination,{method:'POST',signal,accessFingerprint,headers:{'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify(body)});
  } catch(error) {
    if(error instanceof ApiError && error.status>=500 && !signal?.aborted) {
      const scopeQuery=path.includes('?')?path.slice(path.indexOf('?')):'';
      try { return await authenticatedRequest<Outcome>(`${auctionBase}/auction-operations/by-key/${encodeURIComponent(key)}${scopeQuery}`,{signal,accessFingerprint}); }
      catch { /* Unknown is not a refusal or success: caller retains the command for explicit retry. */ }
    }
    throw error;
  }
}
const BID_SCHEDULE = 'usd-v2';
export const bidQuoteRequest = (subject_id:string,subject_revision:number,price_minor:number):QuoteInput =>
  ({subject_id,subject_revision,price_minor,purpose:'bid',currency:'USD',schedule_id:BID_SCHEDULE,source:'sample'});
export type QuotePreview={id:string;buyer_fee_minor:number;shipping_minor:number;tax_minor:number;total_minor:number;expires_at:string;auction_revision:number;quote_revision:number;sample:true;request:QuoteInput};
export function quotePreview(value:unknown,amountMinor:number,revision:number,auctionId:string,ownerId:string,currency:'USD'|'LBP'):QuotePreview {
  const fail=()=>{throw new ApiError(503,'malformed_quote','');};
  if(currency!=='USD'||!value||typeof value!=='object'||Array.isArray(value)||!Number.isSafeInteger(amountMinor)||amountMinor<=0||amountMinor>9000000000000) return fail();
  const raw=value as Record<string,unknown>;
  const safeMinor=(amount:unknown):amount is number=>typeof amount==='number'&&Number.isSafeInteger(amount)&&amount>=0&&amount<=18000000000000;
  if(typeof raw.id!=='string'||!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(raw.id)
    ||raw.owner_id!==ownerId||raw.subject_id!==auctionId||raw.subject_revision!==revision
    ||raw.purpose!=='bid'||raw.price_minor!==amountMinor||raw.currency!==currency
    ||raw.schedule_id!==BID_SCHEDULE||raw.sample!==true||raw.source!=='sample'||raw.source_verified!==false
    ||raw.minor_unit_exponent!==2||raw.rounding!=='half_up'
    ||typeof raw.revision!=='number'||!Number.isSafeInteger(raw.revision)||raw.revision<1
    ||!safeMinor(raw.buyer_fee_minor)||!safeMinor(raw.shipping_minor)||!safeMinor(raw.tax_minor)||!safeMinor(raw.payable_minor)
    ||raw.payable_minor!==amountMinor+raw.buyer_fee_minor+raw.shipping_minor+raw.tax_minor
    ||typeof raw.expires_at!=='string'||raw.expires_at.length>64||!/(Z|[+-]\d{2}:\d{2})$/.test(raw.expires_at)
    ||!Number.isFinite(Date.parse(raw.expires_at))) return fail();
  return {id:raw.id,buyer_fee_minor:raw.buyer_fee_minor,shipping_minor:raw.shipping_minor,tax_minor:raw.tax_minor,total_minor:raw.payable_minor,expires_at:raw.expires_at,auction_revision:revision,quote_revision:raw.revision,sample:true,
    request:bidQuoteRequest(auctionId,revision,amountMinor)};
}
export function minor(value:string):number {
  const normalized=value.replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace('٫','.');
  if(!/^\d{1,14}(\.\d{1,2})?$/.test(normalized)) throw new Error('invalid');
  const [whole,fraction='']=normalized.split('.');
  const exact=BigInt(whole)*100n+BigInt(fraction.padEnd(2,'0'));
  if(exact<1n||exact>9000000000000000n) throw new Error('invalid');
  return Number(exact);
}
export function incrementBands(step:string,extra:readonly {from:string;step:string}[]) {
  if(extra.length>19) throw new Error('invalid');
  const bands=[{from_minor:0,step_minor:minor(step)},...extra.map(band=>({from_minor:minor(band.from),step_minor:minor(band.step)}))];
  if(bands.some((band,index)=>index>0&&band.from_minor<=bands[index-1].from_minor)) throw new Error('invalid');
  return bands;
}
export function displayMinor(value:number,currency:string,locale:string) {
  if(currency!=='USD'||!Number.isSafeInteger(value)||value<0||value>9000000000000000) throw new Error('invalid_minor_units');
  const language=locale==='ar'?'ar-LB':'en-US'; const exact=BigInt(value);
  const fraction=new Intl.NumberFormat(language,{useGrouping:false,minimumIntegerDigits:2,maximumFractionDigits:0}).format(exact%100n);
  // Format the integer and replace only its fraction: no binary floating-point cent rounding.
  return new Intl.NumberFormat(language,{style:'currency',currency,minimumFractionDigits:2,maximumFractionDigits:2})
    .formatToParts(exact/100n).map(part=>part.type==='fraction'?fraction:part.value).join('');
}
/** The one price format of the buying pages, the same text as the public bid history: "4,300.00 USD". */
export function bidMoney(value:number,locale:'en'|'ar',currency='USD') {
  if(!Number.isSafeInteger(value)||value<0) throw new Error('invalid_minor_units');
  const exact=BigInt(value);
  return exactMoney(`${exact/100n}.${String(exact%100n).padStart(2,'0')}`,currency,locale);
}
/** An amount as the buyer would type it in a bid field: "210" or "210.50". */
export function amountText(value:number) {
  const exact=BigInt(value),cents=exact%100n;
  return `${exact/100n}${cents?`.${String(cents).padStart(2,'0')}`:''}`;
}
/** A date and time on the Beirut clock; the text around it says that it is Beirut time. */
export function beirutTime(value:string,locale:'en'|'ar',seconds=false) {
  return new Intl.DateTimeFormat(locale==='ar'?'ar-LB':'en-US',{timeZone:'Asia/Beirut',month:'short',day:'numeric',hour:'numeric',minute:'2-digit',...(seconds?{second:'2-digit' as const}:{})}).format(new Date(value));
}
export function errorCopy(error:unknown,t:Record<string,string>) {
  if(error instanceof ApiError) return t[error.code]??(error.status===403?t.denied:error.status===401?t.signin:error.status>=500?t.unavailable:t.invalid);
  return t.invalid;
}
