"""Bounded live facts and producer-fenced consumption."""
import asyncio
import os
import time
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from uuid import UUID
from typing import Literal

import jwt
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from bt_bulkheads import Unavailable
from bt_contracts.eligibility.decisions.v1 import RequestFacts
from bt_runtime.principal import current_principal



class QuoteFacts(BaseModel):
    model_config = ConfigDict(extra='ignore')
    quote_id: UUID
    quote_revision: int = Field(strict=True, ge=1)
    buyer_id: UUID
    organization_id: UUID
    source_id: UUID
    source_revision: int = Field(strict=True, ge=1)
    kind: Literal['brand']
    currency: Literal['USD']
    status: Literal['valid']
    economics: Literal['committed']
    accepted_at: datetime
    expires_at: None
    schedule_id: Literal['usd-job-v2']
    policy_revision: Literal[2]


class BrandFacts(BaseModel):
    model_config = ConfigDict(extra='ignore')
    id: UUID
    kind: str
    state: str
    platform_onboarded: StrictBool
    authenticated_business: StrictBool
    capabilities: list[str] = Field(max_length=16)


class CurrentProvider:
    def __init__(self, app):
        self.app = app

    async def read(self, name, path, authorization, *, internal=False):
        if internal:
            key = os.environ.get('BT_SERVICE_AUTH_PRIVATE_KEY')
            if not key:
                raise ValueError('Current service authorization unavailable')
            now = int(time.time())
            token = jwt.encode({'sub': 'eligibility', 'type': 'service',
                'iss': self.app.state.settings.auth_issuer, 'aud': name,
                'iat': now, 'exp': now + 30}, key.replace('\\n', '\n'), algorithm='RS256')
            authorization = 'Bearer ' + token
        response = await getattr(self.app.state, name).request('GET', path,
            headers={'Authorization': authorization})
        if isinstance(response, Unavailable) or response.status_code != 200:
            raise ValueError('Current source unavailable')
        return response.json()

    async def __call__(self, consent_id, actor_id, authorization):
        # Read-only callers still serialize with withdrawal and reassignment.
        from bt_runtime.app.db import unit_of_work
        async with unit_of_work(self.app.state.pool, lock_key='consent:' + str(consent_id)) as tx:
            return await self.load(tx, consent_id, actor_id, authorization)

    @asynccontextmanager
    async def consumption(self, tx, command, actor_id, authorization):
        authority = getattr(self.app.state, 'eligibility_authority', None)
        if authority is None:
            raise ValueError('Current authority fence unavailable')
        # The authority owns producer locks, never a cached validity assertion.
        # Its context must retain them until after the command transaction commits.
        async with authority.fence(command, actor_id, authorization):
            yield await self.load(tx, command.consent_id, actor_id, authorization)

    async def load(self, tx, consent_id, actor_id, authorization):
        async with asyncio.timeout(1.2):
            consent = await tx.fetchrow('SELECT * FROM eligibility_consents WHERE id=$1 FOR UPDATE', consent_id)
            assignment = await tx.fetchrow('SELECT * FROM eligibility_consent_assignments WHERE consent_id=$1 AND revoked_at IS NULL', consent_id)
            if consent is None or assignment is None or not assignment['quote_id'] or not assignment['brand_approver_id']:
                raise ValueError('Current assignment unavailable')
            person = await current_principal(self.app.state.identity, authorization.split(' ', 1)[1], 'eligibility-current')
            if isinstance(person, Unavailable) or person.actor.subject_id != actor_id:
                raise ValueError('Current identity unavailable')
            source = RequestFacts.model_validate(await self.read('catalog',
                f"/internal/v2/customization-requests/{consent['request_id']}?expected_revision={consent['request_revision']}", authorization, internal=True))
            quote = QuoteFacts.model_validate(await self.read('pricing',
                f"/internal/v3/quotes/{assignment['quote_id']}/validation?buyer_id={consent['buyer_id']}", authorization, internal=True))
            brand = BrandFacts.model_validate(await self.read('identity', f"/v1/businesses/{consent['brand_id']}", authorization))
            if (source.id != consent['request_id'] or source.buyer_id != consent['buyer_id']
                    or source.brand_id != consent['brand_id'] or source.revision != consent['request_revision']
                    or quote.quote_id != assignment['quote_id'] or quote.buyer_id != source.buyer_id
                    or quote.organization_id != source.brand_id or quote.source_id != source.id
                    or quote.source_revision != source.revision):
                raise ValueError('Current bindings changed')
            now = datetime.now(timezone.utc)
            return dict(schema_version='eligibility-current.v1', subject_id=str(source.buyer_id),
                organization_id=str(source.brand_id), watch_id=str(source.watch_id), request_id=str(source.id),
                request_revision=source.revision, quote_id=str(quote.quote_id), quote_revision=quote.quote_revision,
                consent_revision=consent['revision'], reviewer_id=str(assignment['reviewer_id']),
                brand_approver_id=str(assignment['brand_approver_id']), assignment_revision=assignment['revision'],
                policy_revision='objective-identity-v1', purpose=consent['purpose'], identity_current=source.identity_current,
                organization_current=(brand.id == source.brand_id and brand.kind == 'brand'
                    and brand.state == 'active' and brand.platform_onboarded
                    and brand.authenticated_business and 'customization' in brand.capabilities),
                assignment_current=(actor_id == assignment['reviewer_id'] or (
                    person.actor.organization_id == source.brand_id and source.brand_id in person.organizations)),
                accepted_scope_current=True, commitment_current=source.commitment_current,
                source_facts_current=source.source_facts_current, synthetic_identity_pass=source.synthetic_identity_pass,
                now=now.isoformat(), expires_at=(now + timedelta(seconds=30)).isoformat())
