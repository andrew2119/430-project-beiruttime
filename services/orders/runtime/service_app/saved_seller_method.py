"""Current saved simulated obligation method; never a payout destination."""

from bt_contracts.orders.journal.v2 import SavedSimulatedMethod


async def lock_seller_method(tx, seller_id):
    await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'seller-method:' + str(seller_id))
    return await tx.fetchrow('''SELECT * FROM l13_saved_seller_methods WHERE seller_id=$1
                               ORDER BY revision DESC LIMIT 1''', seller_id)


def method_fact(row):
    return SavedSimulatedMethod(id=row['id'], payer_id=row['seller_id'], organization_id=None,
                                route=row['route'], reference='SIM-METHOD-' + str(row['id']))


async def saved_method(tx, seller_id):
    row = await lock_seller_method(tx, seller_id)
    return method_fact(row) if row is not None else None
