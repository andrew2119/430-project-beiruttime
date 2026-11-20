ALTER TABLE l24_refund_delivery
    DROP CONSTRAINT l24_refund_delivery_operation_id_fkey,
    ADD CONSTRAINT l24_refund_delivery_operation_id_fkey
        FOREIGN KEY (operation_id) REFERENCES l13_money_operations(id);
