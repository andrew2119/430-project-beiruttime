"""Reviewed producer read for quality operations in a restored database set."""

from contextlib import asynccontextmanager
from uuid import UUID

from .modules import discover


QUALITY_QUERY_ID = 'quality-preservation.v1'
QUALITY_SQL = 'SELECT * FROM public.quality_preservation_v1($1::text[], $2::jsonb)'
QUALITY_DATABASES = ('service-operations', 'orders')


def validated_operations(operation_ids):
    operations = list(operation_ids)
    if (not operations or any(not isinstance(value, str) or str(UUID(value)) != value
                              for value in operations)
            or len(set(operations)) != len(operations)):
        raise ValueError('invalid_quality_operation_ids')

    return operations


def quality_module(modules_path):
    return next(module for module in discover(modules_path) if module.id == 'L17.quality')


@asynccontextmanager
async def quality_sql_snapshot(modules_path, restored, operation_ids):
    """Yield the read-only connection and verified Orders bindings for QUALITY_SQL."""
    operations = validated_operations(operation_ids)
    snapshot = quality_module(modules_path).load('restore.py:orders_snapshot')
    async with snapshot(*(restored[domain] for domain in QUALITY_DATABASES), operations) as probe:
        yield probe


async def quality_preservation(modules_path, restored, operation_ids):
    """Return one evidence row per requested canonical operation reference."""
    operations = validated_operations(operation_ids)
    read = quality_module(modules_path).load('restore.py:preservation')
    rows = await read(*(restored[domain] for domain in QUALITY_DATABASES), operations)
    by_operation = {row['operation_id']: row for row in rows}
    if len(by_operation) != len(rows) or not by_operation.keys() <= set(operations):
        raise ValueError('invalid_quality_evidence')
    return [
        by_operation.get(operation, {
            'operation_id': operation, 'passed': False, 'actual_receipt_preserved': False,
            'current_checks_preserved': False, 'custody_preserved': False,
        })
        for operation in operations
    ]
