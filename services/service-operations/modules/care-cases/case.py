"""The care request a customer has open with the business they chose for servicing.

The saved service choice is the only authority: it names the customer and the business.
A request lasts while that business stays chosen. After the customer moves to another business,
coming back starts a new request, so an old one never reopens.
The watch reference belongs to the request: customers describe the watch itself in each record.
"""
from dataclasses import dataclass
from uuid import UUID, uuid5

NAMESPACE = UUID('6f1d6c1e-9a57-4f51-8a3a-0d8f6c1b2e47')
# `since` is the choice revision at which the customer last chose a different business.
QUERY = '''SELECT c.actor_id, c.id, c.organization_id, p.revision AS profile_revision, p.capabilities, p.published,
        COALESCE((SELECT max((d.result->>'revision')::int) FROM directory_commands d
            WHERE d.actor_id = c.actor_id AND d.command = 'choose'
            AND d.result->>'organization_id' <> c.organization_id::text), 0) AS since
    FROM directory_choices c JOIN directory_profiles p ON p.organization_id = c.organization_id
    WHERE c.actor_id = ANY($1::uuid[]) AND c.purpose = 'servicing' '''


@dataclass(frozen=True)
class Case:
    request_id: UUID
    watch_id: UUID
    organization_id: UUID
    customer_id: UUID
    revision: int
    profile_revision: int
    capabilities: frozenset
    published: bool

    def offers(self, capability: str) -> bool:
        return self.published and capability in self.capabilities


def case_of(row) -> Case:
    pair = f"{row['id']}:{row['organization_id']}:{row['since']}"
    return Case(uuid5(NAMESPACE, 'request:' + pair), uuid5(NAMESPACE, 'watch:' + pair), row['organization_id'],
                row['actor_id'], row['since'] + 1, row['profile_revision'], frozenset(row['capabilities']),
                row['published'])


async def current_case(connection, customer: UUID, *, lock: bool = False) -> Case | None:
    """With `lock`, the choice and the public profile stay as read until the transaction ends."""
    row = await connection.fetchrow(QUERY + ('FOR SHARE' if lock else ''), [customer])
    return case_of(row) if row else None


async def current_cases(connection, customers: list) -> dict:
    return {row['actor_id']: case_of(row) for row in await connection.fetch(QUERY, customers)}


async def business_offers(connection, organization: UUID, capability: str) -> bool:
    return bool(await connection.fetchval('''SELECT published AND $2 = ANY(capabilities) FROM directory_profiles
        WHERE organization_id = $1''', organization, capability))
