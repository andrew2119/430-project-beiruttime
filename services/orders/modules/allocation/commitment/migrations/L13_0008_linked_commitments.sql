ALTER TABLE l08_orders ADD COLUMN commitment_successor_id uuid
 REFERENCES l08_orders(id) DEFERRABLE INITIALLY DEFERRED;
ALTER TABLE l08_orders ADD CONSTRAINT l13_commitment_successor_not_self
 CHECK (commitment_successor_id IS NULL OR (commitment_successor_id<>id AND order_kind='sale'));
DROP INDEX l08_one_commitment;
CREATE UNIQUE INDEX l08_one_commitment ON l08_orders(watch_id)
 WHERE state<>'expired_released' AND commitment_successor_id IS NULL;
