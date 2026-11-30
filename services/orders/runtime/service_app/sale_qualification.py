"""Verify an explicit Identity permission through the sale transaction cutoff."""

from pydantic import AwareDatetime, TypeAdapter


async def identity_permission(ports, tx, actor, organization, session, permission, deadline):
    query = {'actor_id': str(actor), 'organization_id': str(organization) if organization else None,
             'session_id': session, 'permission': permission, 'hold_until': deadline.isoformat()}
    proof = await ports.transport.request_json('identity', 'POST', '/internal/v1/inspection-actor-permissions', binding=query)
    try:
        held = TypeAdapter(AwareDatetime).validate_python(proof['held_until'])
        echoed = dict(proof['query'])
        echoed['hold_until'] = TypeAdapter(AwareDatetime).validate_python(echoed['hold_until']).isoformat()
        if echoed != query or proof.get('permitted') is not True or held < deadline:
            raise ConnectionError('inspection_permission_unavailable')
    except (ValueError, TypeError, KeyError):
        raise ConnectionError('inspection_permission_unavailable') from None
    if await tx.fetchval('SELECT clock_timestamp()') >= deadline:
        raise ConnectionError('inspection_permission_expired')
