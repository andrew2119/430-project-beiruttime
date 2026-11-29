import {useEffect,useState} from 'react';
import en from './en.json';
import ar from './ar.json';
import { ApiError } from '@/lib/api/client';
import { normalizeDigits } from '@beirut-time/i18n';
import type {AllocationOperation,Order} from '@contracts/contracts-orders/allocation';
import {formatBeirutDateTime,formatTimeLeft} from '../../../packages/ui/src/foundation/numbers';
import {fill} from './connected-copy';
export function copy(locale:'en'|'ar'):Record<string,string>{return locale==='ar'?ar:en;}
export function errorText(error:unknown,t:Record<string,string>){
  if(!(error instanceof ApiError))return t.tryLater;
  if(error.status===401)return t.signInBody;
  if(error.status===403)return t.noPermission;
  if(error.code==='stale_revision')return t.stale;
  return t[error.code]??(error.status===422?t.invalid:t.tryLater);
}
export function requireAcknowledgedOperation(value:AllocationOperation){
  if(value.status==='denied')throw new ApiError(409,value.code??'denied',value.request_id);
  if(value.status!=='succeeded')throw new ApiError(503,value.status,value.request_id);
  return value;
}
export function validatedReservation(value:AllocationOperation,watchId:string,buyerId:string){
  const reference=typeof value.request_id==='string'?value.request_id:'';
  if(!uuid.test(value.id)||!reference)throw new ApiError(503,'invalid_allocation_response',reference);
  if(value.status==='pending'||value.status==='unavailable')throw new ApiError(503,value.status,reference);
  if(value.status==='denied'&&value.payment_authority===false&&!value.order)return value;
  const order=value.order;
  const validClock=order?.state==='awaiting_notification'
    ?order.deadline===null&&!order.notified_at
    :order?.state==='awaiting_payment'&&typeof order.deadline==='string'
      &&Number.isFinite(Date.parse(order.deadline))&&/(Z|[+-]\d{2}:\d{2})$/.test(order.deadline);
  if(value.status!=='succeeded'||!order||order.watch_id!==watchId||order.buyer_id!==buyerId||order.id!==value.resource_id
    ||!validClock||order.payment_authority!==false||!Number.isSafeInteger(order.total_minor)||order.total_minor<=0
    ||order.currency!=='USD'||(order.is_demo!==undefined&&typeof order.is_demo!=='boolean'))throw new ApiError(503,'invalid_allocation_response',reference);
  return value;
}
/** Contact support with the reference the buyer would otherwise have to copy by hand. */
export function supportHref(locale:'en'|'ar',reference?:string|null){
  const value=reference?.trim();
  return `/${locale}/help${value?`?reference=${encodeURIComponent(value)}`:''}#help-support`;
}
/** The Help section that explains buyer fees. */
export function feesHref(locale:'en'|'ar'){return `/${locale}/help#help-fees`;}
export function canonicalReference(value:string){return normalizeDigits(value).trim().toLowerCase();}
/** A typed arrival time such as 2026-11-30T04:50, read as UTC. A date or hour that does not exist is refused. */
export function arrivalTime(value:FormDataEntryValue|null){
  const text=normalizeDigits(String(value??'')).trim().replace(' ','T');
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(text))return null;
  const time=new Date(text+'Z');
  // The Date type rolls 30 February into March, so the value must read back as typed.
  return !Number.isNaN(time.getTime())&&time.toISOString().slice(0,16)===text.slice(0,16)?time:null;
}
export const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/** The buyer's own live reservation of this watch, so checkout never calls it unavailable. */
export function ownReservation(orders:readonly Order[]|undefined,buyer:string|undefined,listingId:string|undefined,watchId:string|undefined):Order|null{
  if(!orders||!buyer)return null;
  return orders.find(order=>order.buyer_id===buyer&&order.state!=='expired_released'
    &&((!!listingId&&order.listing_id===listingId)||(!!watchId&&order.watch_id===watchId)))??null;
}
type Clock={state:string;deadline:string|null;notified_at?:string|null;initiation_extended_until?:string|null};
/** The one payment deadline sentence for an order: the chosen method's deadline,
 * an extension to finish a started payment, or that the time to pay ended. */
export function deadlineText(order:Clock,routeDeadline:string|null|undefined,now:number,locale:'en'|'ar',t:Record<string,string>):string|null{
  if(order.state==='paid_held')return null;
  const time=(value:string)=>formatBeirutDateTime(value,locale,t.zone);
  const extended=order.initiation_extended_until,extra=extended?formatTimeLeft(extended,now,locale):null;
  if(extended&&extra)return fill(t.finishBy,{time:time(extended),left:extra});
  const end=routeDeadline??order.deadline;
  if(!end)return order.state==='awaiting_notification'||!order.notified_at?t.notificationPending:null;
  const left=formatTimeLeft(end,now,locale);
  return left?fill(t.payBy,{time:time(end),left}):fill(t.payEnded,{time:time(end)});
}
/** A clock that moves every half minute while a deadline is on screen.
 * It catches up at once when a deadline appears, so a page left open never
 * starts its count from the time it was first drawn. */
export function useNow(running:boolean,offset=0){
  const [now,setNow]=useState(()=>Date.now());
  useEffect(()=>{
    if(!running)return;
    const tick=()=>setNow(Date.now());
    const first=setTimeout(tick,0),timer=setInterval(tick,30_000);
    return()=>{clearTimeout(first);clearInterval(timer);};
  },[running]);
  return now+offset;
}
