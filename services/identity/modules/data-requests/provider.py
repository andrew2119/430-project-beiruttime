"""A signed-in member downloads their data and asks for their account to be deleted.

A request never names an account: the subject is read from this service's own session records.
Nothing here erases anything.
The deletion request is the newest matching entry in the security history,
so records tied to an order, a watch in custody or a dispute stay exactly as they are.
"""
from uuid import uuid4

from bt_contracts_core.errors import PublicError
from bt_runtime.app.db import unit_of_work
from service_app.identity import live_actor

# Shared with password confirmation, so every check draws on one budget per address and one per account.
ADDRESS_ATTEMPTS = 60
PASSWORD_ATTEMPTS = 10
ACCOUNT_HELPERS = ('require_origin', 'password_matches', 'password_work', 'limit')
REQUESTED, WITHDRAWN = 'data-deletion.requested', 'data-deletion.withdrawn'
# Each list in an export stops here and says so.
EXPORT_ROWS = 200

# Every query is bound to the member's own id and names its columns,
# so no password hash, token, code, evidence file, request id or other person's id can reach an export.
LISTS = {
    'sessions': '''SELECT created_at,expires_at,revoked_at FROM identity_sessions
        WHERE subject_id=$1 ORDER BY created_at DESC,id LIMIT $2''',
    'seller_evidence': '''SELECT kind,created_at FROM identity_private_evidence
        WHERE subject_id=$1 ORDER BY created_at DESC,id LIMIT $2''',
    'business_memberships': '''SELECT b.public_name AS business,m.capabilities,m.qualifications,m.state,m.changed_at
        FROM l02_memberships m JOIN l02_businesses b ON b.id=m.business_id
        WHERE m.subject_id=$1 ORDER BY m.changed_at DESC,m.id LIMIT $2''',
    'access': '''SELECT b.public_name AS business,g.role,g.permissions,g.created_at,g.revoked_at
        FROM identity_access_grants g LEFT JOIN l02_businesses b ON b.id=g.organization_id
        WHERE g.subject_id=$1 ORDER BY g.created_at DESC,g.id LIMIT $2''',
    # Only what the member did: another person's action on this account is not theirs to export.
    'security_history': '''SELECT action,outcome,occurred_at FROM identity_security_audit
        WHERE actor_id=$1 ORDER BY occurred_at DESC,id LIMIT $2''',
}
SINGLE = {
    'contacts': '''SELECT email,phone,email_verified_at,phone_verified_at,updated_at
        FROM l02_contacts WHERE subject_id=$1''',
    'seller_application': '''SELECT status,identity_name,contact,payout_reference,reason,created_at,updated_at
        FROM identity_private_applications WHERE subject_id=$1''',
}


async def deletion_state(tx, subject):
    latest = await tx.fetchrow('''SELECT action,occurred_at FROM identity_security_audit
        WHERE actor_id=$1 AND resource_id=$1 AND action=ANY($2::text[])
        ORDER BY occurred_at DESC,id DESC LIMIT 1''', subject, [REQUESTED, WITHDRAWN])
    requested = latest is not None and latest['action'] == REQUESTED
    return {'schema_version': 1, 'state': 'requested' if requested else 'none',
            'requested_at': latest['occurred_at'] if requested else None}


async def record(tx, request, subject, action):
    # The clock at the moment of writing, so entries written under one account lock keep their order.
    await tx.execute('INSERT INTO identity_security_audit VALUES($1,$2,$2,$3,$4,$5,clock_timestamp())',
                     uuid4(), subject, action, 'accepted', request.state.request_id)


async def collect(tx, account):
    subject = account['id']
    document = {'schema_version': 1, 'created_at': await tx.fetchval('SELECT clock_timestamp()'),
                'account': {'id': str(subject), **{key: account[key] for key in (
                    'email', 'display_name', 'status', 'created_at')}}}
    for name, query in SINGLE.items():
        row = await tx.fetchrow(query, subject)
        document[name] = dict(row) if row else None
    for name, query in LISTS.items():
        rows = await tx.fetch(query, subject, EXPORT_ROWS + 1)
        document[name] = {'items': [dict(row) for row in rows[:EXPORT_ROWS]], 'truncated': len(rows) > EXPORT_ROWS}
    document['deletion'] = await deletion_state(tx, subject)
    return document


def wrong_password():
    # Not 401: the member is still signed in.
    return PublicError('invalid_password', 'That password is not correct.', status=422)


class DataRequests:
    def __init__(self, *, require_origin, password_matches, password_work, limit):
        self.require_origin, self.limit = require_origin, limit
        self.password_matches, self.password_work = password_matches, password_work

    async def status(self, request):
        async with unit_of_work(request.app.state.pool) as tx:
            account, _ = await live_actor(tx, request)
            return await deletion_state(tx, account['id'])

    async def confirm_password(self, request, supplied):
        self.require_origin(request)
        pool = request.app.state.pool
        async with unit_of_work(pool) as tx:
            account, _ = await live_actor(tx, request)
        # Each count commits on its own, so a refused check stays counted.
        for scope, maximum in (('reauth-ip:' + str(request.client.host), ADDRESS_ATTEMPTS),
                               ('reauth-subject:' + str(account['id']), PASSWORD_ATTEMPTS)):
            async with pool.acquire() as tx:
                await self.limit(tx, scope, maximum=maximum)
        if not await self.password_work(self.password_matches, supplied, account['password_hash']):
            raise wrong_password()
        return account['password_hash']

    async def locked(self, tx, request, confirmed):
        account, _ = await live_actor(tx, request, lock=True)
        # A password changed since it was checked is no longer fresh.
        if account['password_hash'] != confirmed:
            raise wrong_password()
        return account

    async def deletion(self, request, command):
        confirmed = await self.confirm_password(request, command.password)
        action, wanted = (REQUESTED, 'requested') if command.action == 'request' else (WITHDRAWN, 'none')
        async with unit_of_work(request.app.state.pool) as tx:
            account = await self.locked(tx, request, confirmed)
            state = await deletion_state(tx, account['id'])
            # Asking again changes nothing, so the first request keeps its date.
            if state['state'] != wanted:
                await record(tx, request, account['id'], action)
                state = await deletion_state(tx, account['id'])
        return state

    async def export(self, request, command):
        confirmed = await self.confirm_password(request, command.password)
        async with unit_of_work(request.app.state.pool) as tx:
            account = await self.locked(tx, request, confirmed)
            document = await collect(tx, account)
            await record(tx, request, account['id'], 'data-export.created')
        return document


def compose(accounts):
    """Build the provider from the accounts module's own security helpers."""
    return DataRequests(**{name: accounts.load('security.py:' + name) for name in ACCOUNT_HELPERS})
