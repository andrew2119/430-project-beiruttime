export type OrderMilestone = 'reserved'|'payment_opened'|'paid'|'watch_received'|'reservation_ended'|'refunded'|'seller_paid';
export type OrderStep = 'open_payment'|'pay'|'check_payment'|'check_expiry'|'ended'|'do_work'|'hand_to_expert'|'deliver'|'check_watch'|'confirm_refund'|'confirm_payout'|'payout_recorded'|'review_after_refund'|'check_money';
type Paid = {paid_at:string;price_minor:number;refunded_minor:number};
export type BuyerReceipt = Paid & {buyer_fee_minor:number;shipping_minor:number;tax_minor:number;total_minor:number;net_minor:number};
/** Null until the fee or payout is confirmed. */
export type SellerReceipt = Paid & {commission_minor:number|null;net_minor:number|null};
type Shared = {order_id:string;listing_id:string|null;simulated:true;order_kind:'sale'|'service_job'|'customization_job';waiting_on:'buyer'|'seller'|'beirut_time'|null;next_step:OrderStep;milestones:{kind:OrderMilestone;at:string}[];money_status:'none'|'refund_pending'|'refunded'|'release_pending'|'released'|'reconciliation'};
export type OrderRecord = Shared & ({role:'buyer';receipt:BuyerReceipt|null}|{role:'seller';receipt:SellerReceipt|null});
