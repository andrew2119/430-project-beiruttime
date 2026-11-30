"""The service store: the same decisions as core.Store, inside the reviewer's lease transaction."""
import json
from .core import Rejected, authorize, check_page, check_scan, outcome, replay

SCOPE = ' FROM fraud_signal_operations WHERE organization=$1 AND subject=$2 AND watch=$3'


class PostgresStore:
    async def scan(self, command, context, photos, bids, now):
        digest = check_scan(command, context, bids, now)
        tx = context['tx']
        scope = (command['organization_id'], command['subject_id'], command['watch_id'])
        for key in (command['operation_id'], json.dumps(scope)):
            await tx.execute('SELECT pg_advisory_xact_lock(hashtextextended($1,0))', 'fraud-signals:' + key)
        row = await tx.fetchrow('SELECT actor,digest,result FROM fraud_signal_operations WHERE operation=$1',
                                command['operation_id'])
        if row:
            replay(row['actor'], (row['digest'], digest), context)
            return json.loads(row['result'])
        revision = await tx.fetchval(
            'SELECT revision FROM fraud_signal_subjects WHERE organization=$1 AND subject=$2 AND watch=$3',
            *scope) or 0
        result = outcome(command, context, photos, bids, revision, now)
        await tx.execute(
            'INSERT INTO fraud_signal_subjects(organization,subject,watch,revision) VALUES($1,$2,$3,$4) '
            'ON CONFLICT(organization,subject,watch) DO UPDATE SET revision=excluded.revision',
            *scope, revision + 1)
        await tx.execute(
            'INSERT INTO fraud_signal_operations(operation,actor,organization,subject,watch,digest,result) '
            'VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)',
            command['operation_id'], context['actor_id'], *scope, digest, json.dumps(result))
        return result

    async def lookup(self, operation_id, context, now):
        row = await context['tx'].fetchrow('SELECT result FROM fraud_signal_operations WHERE operation=$1',
                                           operation_id)
        if not row:
            raise Rejected('denied')
        result = json.loads(row['result'])
        authorize(context, result, now)
        return result

    async def page(self, context, now, page=1, page_size=20):
        authorize(context, context, now)
        check_page(page, page_size)
        scope = (context['organization_id'], context['subject_id'], context['watch_id'])
        total = await context['tx'].fetchval('SELECT count(*)' + SCOPE, *scope)
        rows = await context['tx'].fetch(
            'SELECT result' + SCOPE + ' ORDER BY created_at DESC,operation LIMIT $4 OFFSET $5',
            *scope, page_size, (page - 1) * page_size)
        return {'items': [json.loads(row['result']) for row in rows], 'total': total,
                'page': page, 'page_size': page_size}
