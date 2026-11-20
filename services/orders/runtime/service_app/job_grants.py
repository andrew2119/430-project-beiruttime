"""Redeem exclusively delegated grants in the transaction that creates the receipt."""


async def redeem(tx, grant_id, order_id, purpose, operation_key):
    inserted = await tx.fetchval(
        """INSERT INTO l13_job_grant_redemptions(grant_id,order_id,purpose,operation_key)
           VALUES($1,$2,$3,$4) ON CONFLICT(grant_id) DO NOTHING RETURNING true""",
        grant_id, order_id, purpose, operation_key,
    )
    if not inserted:
        raise PermissionError('job_grant_already_redeemed')
