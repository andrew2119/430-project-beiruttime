"""Local administrative entry point that marks or unmarks a sample bidder; never exposed over HTTP."""
import argparse
import asyncio
from uuid import uuid4

import asyncpg
from bt_runtime.app.db import unit_of_work
from bt_runtime.app.settings import Settings

# Auction admits bids on a labelled sample lot only from this platform role.
# It carries no permission, so it never widens any other capability.
ROLE = 'sample_bidder'


class MarkDenied(ValueError):
    pass


async def mark(pool, email: str, *, revoke: bool = False):
    """Grant or revoke the sample bidder role; returns (subject id, whether anything changed)."""
    email = email.strip().lower()
    if not email or len(email) > 254 or '@' not in email:
        raise MarkDenied('Provide the email of an existing registered sign-in.')
    async with unit_of_work(pool) as tx:
        # The account row lock is the shared Identity fence for every grant change.
        subject = await tx.fetchrow('SELECT id, status FROM identity_accounts WHERE email=$1 FOR UPDATE', email)
        if not subject or (subject['status'] != 'active' and not revoke):
            raise MarkDenied('Register an active sign-in before marking it as a sample bidder.')
        subject = subject['id']
        current = await tx.fetchval("""SELECT id FROM identity_access_grants WHERE subject_id=$1
            AND organization_id IS NULL AND role=$2 AND revoked_at IS NULL LIMIT 1""", subject, ROLE)
        if bool(current) != revoke:
            return str(subject), False
        request_id = 'sample-bidder-' + str(uuid4())
        if revoke:
            await tx.execute("""UPDATE identity_access_grants SET revoked_at=coalesce(revoked_at,now())
                WHERE subject_id=$1 AND organization_id IS NULL AND role=$2""", subject, ROLE)
            await tx.execute('UPDATE identity_sessions SET revoked_at=coalesce(revoked_at,now()) WHERE subject_id=$1', subject)
        else:
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions)
                VALUES($1,$2,$3,'{}')""", uuid4(), subject, ROLE)
        await tx.execute('UPDATE identity_accounts SET access_revision=access_revision+1 WHERE id=$1', subject)
        await tx.execute("""INSERT INTO identity_security_audit(id,actor_id,resource_id,action,outcome,request_id)
            VALUES($1,NULL,$2,$3,'accepted',$4)""", uuid4(), subject,
            'sample-bidder.revoke' if revoke else 'sample-bidder.grant', request_id)
        return str(subject), True


async def run(email, revoke):
    pool = await asyncpg.create_pool(Settings().database_url, min_size=1, max_size=1)
    try:
        return await mark(pool, email, revoke=revoke)
    finally:
        await pool.close()


def main():
    parser = argparse.ArgumentParser(description='Mark an existing registered sign-in as a sample bidder, or remove the mark.')
    parser.add_argument('--email', required=True)
    parser.add_argument('--revoke', action='store_true', help='Remove the mark and end its current sessions.')
    args = parser.parse_args()
    try:
        subject, changed = asyncio.run(run(args.email, args.revoke))
    except MarkDenied as exc:
        parser.exit(1, str(exc) + '\n')
    if not changed:
        print('No change: ' + subject + (' is not' if args.revoke else ' is already') + ' a sample bidder.')
    elif args.revoke:
        print('Sample bidder mark removed: ' + subject + '. Its sessions have ended.')
    else:
        print('Sample bidder marked: ' + subject + '. Bids on sample lots are accepted from now on.')


if __name__ == '__main__':
    main()
