/** A disputed result carries no amount. */
export type Refund = {refund_id:string;order_id:string;listing_id:string|null;state:'pending'|'confirmed'|'review';amount_minor:number|null;recorded_at:string};
/** A refund the signed-in team member can carry out now. */
export type RefundDue = {order_id:string;listing_id:string|null;order_revision:number;reason:'returned'|'cancelled';amount_minor:number;since:string|null};
export type PayoutState = 'review'|'refunded'|'paid'|'confirming'|'on_hold'|'awaiting_receipt'|'window_open'|'due';
/** Fee and payout exist only once the payout is confirmed. */
export type Payout = {order_id:string;listing_id:string|null;state:PayoutState;price_minor:number|null;fee_minor:number|null;payout_minor:number|null;paid_at:string|null;closes_at:string|null};
export type HandoverState = 'awaiting_handover'|'handed_to_expert'|'with_expert'|'handed_to_buyer'|'received'|'held'|'returned';
export type HandoverProblem = 'wrong_watch'|'missing_accessories'|'condition';
export type HandoverItem = {order_id:string;listing_id:string|null;buying:boolean;state:HandoverState};
/** action is what this viewer can record now; hold is why the watch cannot move. */
export type Handover = {order_id:string;listing_id:string|null;order_revision:number;state:HandoverState;problem:HandoverProblem|null;received_at:string|null;closes_at:string|null;
  paid:boolean;private:boolean;action:'handover'|'receipt'|'expert_receipt'|'expert_handover'|null;
  hold:'cancellation_hold'|'payment_not_held'|null;
  /** Only for the assigned expert of a private sale. */
  assignment_id?:string|null};
/** Internal read for the review service. Only `released` carries a release time. */
export type ReleasedPurchase = {purchase_id:string;watch_id:string;listing_id:string|null;organization_id:string|null;buyer_id:string;seller_id:string;state:'released'|'pending'|'not_released'|'review';released_at:string|null;source_revision:number;quote_revision:number|null;policy_revision:number;simulated:true};
/** An order that has a receipt now. total_minor is the buyer's own line. */
export type ReceiptItem = {order_id:string;listing_id:string|null;buying:boolean;total_minor:number|null;paid_at:string};
/** A released purchase its signed-in buyer may review. */
export type ReviewablePurchase = {purchase_id:string;watch_id:string;listing_id:string|null;organization_id:string|null;seller_id:string;released_at:string;source_revision:number;quote_revision:number|null;policy_revision:number};
/** Public: one released watch sale of a shop, newest first, at most 100. Never a buyer, order or price. */
export type CompletedSale = {listing_id:string;released_at:string};
export type CompletedSales = {simulated:true;items:CompletedSale[]};
export type ReturnState = 'none'|'requested'|'permitted'|'declined'|'unresolved'|'received';
export type ReturnItem = {order_id:string;listing_id:string|null;buying:boolean;state:ReturnState};
/** Reasons reach only the buyer and the person deciding. */
export type ReturnRecord = {order_id:string;listing_id:string|null;order_revision:number;state:ReturnState;buying:boolean;reviewing:boolean;
  reason:string|null;decision_reason:string|null;requested_at:string|null;received_at:string|null;problem:HandoverProblem|null;
  sent_accessories:string[];refund:'pending'|'confirmed'|'review'|null;action:'request'|'decide'|'receive'|null;hold:'payment_not_held'|null};
