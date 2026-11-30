import type { Quote } from '../quotes';
export type Offer = {id:string;listing_id:string;listing_revision:number;revision:number;buyer_id:string;seller_id:string;organization_id:string|null;state:'open'|'acceptance_pending'|'accepted'|'rejected'|'expired'|'closed'|'lost';expires_at:string;quote:Quote;order_id:string|null;counter_minor?:number|null;counter_expires_at?:string|null;agreed_counter?:boolean;party?:'buyer'|'seller'};
export type OfferOutcome = {operation_id?:string;status:'succeeded'|'denied'|'pending';code?:string;offer:Offer};
/** Only the seller of the listing can read this. */
export type OfferMinimum = {listing_id:string;minimum_minor:number|null};
