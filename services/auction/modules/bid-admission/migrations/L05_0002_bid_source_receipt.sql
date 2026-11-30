CREATE INDEX auction_bid_source_receipt_idx ON outbox
 ((envelope->>'subject'), (envelope->'data'->>'sequence'))
 WHERE destination='communications'
   AND envelope->>'source'='auction'
   AND envelope->>'type'='auction.bid-accepted.v1';
