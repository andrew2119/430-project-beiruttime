CREATE INDEX l13_auction_pending_movements_by_order
 ON l13_money_operations(order_id) WHERE state='pending' AND kind IN ('release','refund');
