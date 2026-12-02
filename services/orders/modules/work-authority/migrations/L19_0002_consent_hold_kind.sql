-- A withdrawn consent holds a request's unfinished customization jobs through the same hold table.
-- Widening one allowed value only: no row is read, moved or removed. Safe to run twice.
ALTER TABLE l19_order_work_holds DROP CONSTRAINT IF EXISTS l19_order_work_holds_kind_check;
ALTER TABLE l19_order_work_holds ADD CONSTRAINT l19_order_work_holds_kind_check
 CHECK(kind IN ('loss','damage','material_change','consent_withdrawn'));
