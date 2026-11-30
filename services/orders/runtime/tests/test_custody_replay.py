import json
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import asyncpg
import pytest
from bt_runtime.modules import discover


def custody_repository():
    from bt_runtime.app.settings import Settings

    settings = Settings(service_name='orders', database_url='postgresql://unused/unused')
    return next(module for module in discover(settings.modules_path) if module.id == 'L24.custody')


@pytest.mark.asyncio
@pytest.mark.parametrize(('mismatch', 'stored_action_allowed', 'code'), [
    ('order', True, 'not_found'),
    ('actor', True, 'not_found'),
    ('organization', True, 'not_found'),
    ('action', True, 'conflict'),
    ('action', False, 'not_found'),
    ('payload', True, 'conflict'),
    (None, True, None),
])
async def test_command_replay_checks_private_scope_before_comparing_payload(
    database_url, monkeypatch, mismatch, stored_action_allowed, code,
):
    module = custody_repository()
    PostgresCustody = module.load('postgres.py:PostgresCustody')
    Context = module.load('domain.py:Context')
    CustodyError = module.load('domain.py:CustodyError')
    context = Context('test-buyer', None)
    order_id = str(uuid4())
    body = dict(schema_version='custody.v1', operation_id='test-private-replay', subject_id=order_id,
                watch_id='test-watch', actor_id=context.actor_id, organization_id=None, expected_revision=0,
                source_revision=1, quote_id='test-quote', quote_revision=1, policy_revision=1,
                watch_revision=1, action='dispatch' if mismatch == 'action' else 'prepare')
    changes = {
        'order': {'subject_id': str(uuid4())},
        'actor': {'actor_id': 'test-other-actor'},
        'organization': {'organization_id': 'test-other-organization'},
        'action': {'action': 'prepare'},
        'payload': {'expected_revision': body['expected_revision'] + 1},
    }
    original = body | changes.get(mismatch, {})
    result = {'operation_id': body['operation_id']}
    pool = await asyncpg.create_pool(database_url, min_size=1, max_size=1)
    try:
        await pool.execute(
            'INSERT INTO l24_custody_operations(operation_id,order_id,revision,request,result) VALUES($1,$2,1,$3,$4)',
            body['operation_id'], original['subject_id'], json.dumps(original), json.dumps(result),
        )
        custody = PostgresCustody(pool, None)
        permitted_actions = {body['action']}
        if stored_action_allowed:
            permitted_actions.add(original['action'])
        current = AsyncMock(return_value=SimpleNamespace(order_id=order_id, permitted_actions=permitted_actions))
        monkeypatch.setattr(custody, 'current', current)

        if code is None:
            assert await custody.execute(context, body) == result
            assert current.await_args.kwargs == {'command': original, 'replay': True, 'operation_lookup': False}
        else:
            with pytest.raises(CustodyError, match=f'^{code}$'):
                await custody.execute(context, body)
        assert await pool.fetchval('SELECT count(*) FROM l24_custody_operations') == 1
    finally:
        await pool.close()
