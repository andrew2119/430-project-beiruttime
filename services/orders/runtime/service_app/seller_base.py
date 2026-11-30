"""Exact native seller-base custody and exclusive reservation binding."""


def matches_watch(row, watch):
    return ((watch['status'], watch['source_kind'], watch['source_id'], watch['revision'], watch['sale_mode']) ==
            ('fenced', 'customization_seller_base', row['operation_id'], row['watch_revision'], 'seller_base'))


async def seller_base(tx, binding, watch):
    row = await tx.fetchrow('''SELECT * FROM l24_customization_seller_bases WHERE request_id=$1 AND request_revision=$2
        AND buyer_id=$3 AND brand_id=$4 AND watch_id=$5 AND watch_revision=$6
        AND catalog_ack IS NOT NULL AND NOT rejected''', binding.request_id, binding.request_revision,
        binding.buyer_id, binding.organization_id, binding.watch_id, binding.expected_revision)
    return row if row and matches_watch(row, watch) else None
