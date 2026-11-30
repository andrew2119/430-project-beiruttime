"""Deploy-applied verified sample contacts: each set's paying sample accounts get a verified sample email.

A payment notice is delivered only to a verified contact, and a sample account cannot add one on the site,
because that step asks for a password; so each set's buyer and rival account (demo_seed.CONTACT_ROLES) gets
one at its own pinned sample address, marked sample, as a verified sample challenge leaves it, and the same
contact-verified event goes to Communications and Auction. Each row and event is entered in the seed's
ownership record, so the removal step takes them away.
It writes a contact only for the seed's own active account at its pinned address, locked first without
waiting and then checked, and never for an account that already has a contact row the seed did not create.
"""
from bt_contracts_core.models import EventEnvelope
from bt_events import enqueue
from bt_runtime import demo_seed

ACCOUNT = "t.email=$4 AND t.status='active'"


async def apply(settings):
    if not demo_seed.enabled():
        return {'skipped': 'switch'}
    counts = {'created': 0, 'kept': 0, 'foreign': 0, 'busy': 0, 'no_account': 0}
    async with demo_seed.transaction(settings.database_url, 'identity-contacts') as tx:
        for person in demo_seed.contact_accounts():
            key = demo_seed.demo_key(person.sample_set, 'contact', person.role)
            if await demo_seed.owned(tx, 'l02_contacts', {'subject_id': person.id}, key):
                counts['kept'] += 1
                continue
            found = await demo_seed.locked_owned(tx, 'identity_accounts', {'id': person.id}, person.key, ACCOUNT,
                                                 (person.email,))
            if found is None:
                demo_seed.report('identity-contacts', f'busy {key}: the account is being changed')
                counts['busy'] += 1
                continue
            if not found:
                counts['no_account'] += 1
                continue
            row = await tx.fetchrow('''INSERT INTO l02_contacts(subject_id,email,email_verified_at,email_sample)
                VALUES($1,$2,now(),true) ON CONFLICT DO NOTHING RETURNING *''', person.id, person.email)
            if row is None:
                demo_seed.report('identity-contacts', f'foreign {key}: a contact the seed did not create exists')
                counts['foreign'] += 1
                continue
            await demo_seed.record(tx, key, 'l02_contacts', {'subject_id': row['subject_id']})
            async with demo_seed.events(tx, key):
                await enqueue(tx, EventEnvelope(
                    type='identity.contact-verified.v1', source='identity', subject=str(person.id),
                    request_id=demo_seed.REQUEST_ID,
                    data={'subject_id': str(person.id), 'channel': 'email', 'revision': row['revision'],
                          'sample': True},
                ), ['communications', 'auction'])
            counts['created'] += 1
    return counts
