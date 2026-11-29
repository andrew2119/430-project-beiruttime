/** The words for an auction that no longer takes bids. A seller's cancel reads as its own outcome, never as a hold. */
type Words={heldStatus:string;saleHeld:string;cancellingStatus:string;cancelledStatus:string;saleCancelling:string;saleCancelled:string};
export function heldCopy(mode:string|undefined,t:Words):{status:string;body:string;hue:'orange'|'neutral'}{
  if(mode==='cancelled')return {status:t.cancelledStatus,body:t.saleCancelled,hue:'neutral'};
  if(mode==='cancellation_pending')return {status:t.cancellingStatus,body:t.saleCancelling,hue:'orange'};
  return {status:t.heldStatus,body:t.saleHeld,hue:'orange'};
}
