export type OrderMilestone = 'reserved'|'payment_opened'|'paid'|'reservation_ended'|'refunded'|'seller_paid'|'handed_to_expert'|'expert_received'|'handed_to_buyer'|'buyer_received'|'handover_problem'|'return_requested'|'return_allowed'|'return_declined'|'return_received'|'return_problem';
export type OrderStep = 'open_payment'|'pay'|'check_payment'|'check_expiry'|'ended'|'not_recorded'|'confirm_refund'|'confirm_payout'|'payout_recorded'|'review_after_refund'|'check_money'|'delivery_open'|'confirm_receipt'|'delivery_done'|'delivery_held'|'return_waiting'|'return_open'|'return_disputed'|'return_done'|'receipt_paused'|'refund_due';
type Paid = {paid_at:string;price_minor:number};
export type BuyerReceipt = Paid & {refunded_minor:number;buyer_fee_minor:number;shipping_minor:number;tax_minor:number;total_minor:number;net_minor:number};
/** Null until the fee or payout is confirmed. */
export type SellerReceipt = Paid & {commission_minor:number|null;net_minor:number|null};
type Shared = {order_id:string;listing_id:string|null;simulated:true;waiting_on:'buyer'|'seller'|'beirut_time'|null;next_step:OrderStep;milestones:{kind:OrderMilestone;at:string}[];money_status:'none'|'refund_pending'|'refunded'|'release_pending'|'released'|'reconciliation'};
export type OrderRecord = Shared & ({role:'buyer';receipt:BuyerReceipt|null}|{role:'seller';receipt:SellerReceipt|null});
