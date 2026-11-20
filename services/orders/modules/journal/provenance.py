"""Verify exact records against the native producer transactions."""


async def verify_origins(tx, selection, *, current_operation_id, current_receipt_revision):
    if not isinstance(current_operation_id, str) or not current_operation_id:
        return False
    custody = {
        (selection.current_custody_operation_id, current_receipt_revision),
        (current_operation_id, selection.current_custody_revision),
        *((item.custody_operation_id, item.custody_revision) for item in selection.operations),
    }
    custody_rows = await tx.fetch(
        """SELECT o.operation_id,o.revision FROM l24_custody_origins p
           JOIN l24_custody_operations o USING (operation_id)
           JOIN l24_custody_records current ON current.order_id=o.order_id
           WHERE o.order_id=$1 AND o.operation_id=ANY($2::text[])
             AND (o.operation_id<>$3 OR o.result=current.body)""",
        str(selection.order_id), list({key for key, _ in custody}), current_operation_id,
    )
    if custody != {(row['operation_id'], row['revision']) for row in custody_rows}:
        return False

    return await verify_money_origins(
        tx, selection.order_id, {item.operation_id: item.operation_revision for item in selection.operations},
    )


async def verify_money_origins(tx, order_id, movements):
    money_rows = await tx.fetch(
        """SELECT p.operation_id,p.operation_revision FROM l13_movement_origins p
           JOIN l13_money_operations m ON m.id=p.operation_id
           JOIN l13_money_callbacks c ON c.event_id=p.confirmation_event_id AND c.operation_id=m.id
           JOIN l13_journal_groups g ON g.order_id=m.order_id
           JOIN l13_payment_origins paid ON paid.posting_id=g.id
           JOIN l13_payment_callbacks pc ON pc.event_id=paid.confirmation_event_id AND pc.attempt_id=g.attempt_id
           WHERE m.order_id=$1 AND p.operation_id=ANY($2::uuid[])""",
        order_id, list(movements),
    )
    return movements == {row['operation_id']: row['operation_revision'] for row in money_rows}
