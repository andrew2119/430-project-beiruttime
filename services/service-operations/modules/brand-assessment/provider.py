"""Fresh independent brand qualification and current customization scope."""
import asyncio
from datetime import datetime, timezone
from uuid import UUID

from bt_contracts.service.brand_assessment.authority import (
    AssessmentAuthority, ReplacementEligibility, ResponsibleOperator,
)
from service_app.sources import internal_read, official_business, prerequisite
from .postgres import CORRECTION_DIMENSIONS


class Provider:
    def __init__(self, request):
        self.request = request

    async def resolve(self, actor, organization, subject):
        return await self._resolve(actor, organization, subject)

    async def replacement(self, actor, organization, subject, source_assignee, source_revision):
        return await self._resolve(actor, organization, subject, (source_assignee, source_revision))

    async def _resolve(self, actor, organization, subject, source_assignment=None):
        try:
            actor_id, organization_id, subject_id = UUID(actor), UUID(organization), UUID(subject)
            if source_assignment is None:
                facts = AssessmentAuthority.model_validate(await prerequisite(
                    self.request, 'assessment_qualification', actor_id, organization_id, subject_id))
                assignment_current = facts.assignment_current
            else:
                source_assignee, source_revision = source_assignment
                facts = ReplacementEligibility.model_validate(await prerequisite(
                    self.request, 'assessment_replacement_eligibility', actor_id, organization_id,
                    subject_id, UUID(source_assignee), source_revision))
                assignment_current = (facts.source_assignment_current
                    and facts.source_assignee_id == UUID(source_assignee)
                    and facts.assignment_revision == source_revision)
            source, business = await asyncio.gather(
                internal_read(self.request, 'catalog',
                    f'/internal/v2/customization-requests/{subject_id}?expected_revision={facts.request_revision}'),
                official_business(self.request, organization_id, 'customization'),
            )
            if (business.get('kind') != 'brand'
                    or type(business.get('revision')) is not int
                    or business['revision'] != facts.capability_revision):
                raise ValueError('brand_unavailable')
            configuration = source['configuration']
            expected_options = {CORRECTION_DIMENSIONS[option.dimension]: (str(option.option_id), option.option_revision)
                                for option in facts.option_snapshots}
            selections = configuration['selections']
            if (UUID(source['id']), UUID(source['brand_id']), UUID(source['buyer_id']),
                    source['status'], source['revision'], configuration['base_model'],
                    configuration['caliber']) != (
                    subject_id, organization_id, facts.buyer_id, facts.request_state,
                    facts.request_revision, facts.base_id, facts.caliber_id):
                raise ValueError('stale_request')
            if (type(source['revision']) is not int
                    or ('watch_id' in source and UUID(source['watch_id']) != facts.watch_id)
                    or ('watch_revision' in source and (type(source['watch_revision']) is not int
                        or source['watch_revision'] != facts.watch_revision))
                    or selections.keys() != expected_options.keys()
                    or any(type(value['option_revision']) is not int
                           or (str(UUID(value['option_id'])), value['option_revision']) != expected_options[key]
                           for key, value in selections.items())):
                raise ValueError('stale_options')
        except (KeyError, TypeError, AttributeError, ValueError):
            raise ConnectionError('source_unavailable') from None
        if (facts.actor_id, facts.organization_id, facts.subject_id, facts.brand_id) != (
                actor_id, organization_id, subject_id, organization_id):
            raise ConnectionError('scope_unavailable')
        if (not all((facts.active, facts.technical, facts.official_brand, facts.qualified,
                    assignment_current, facts.approval_assignment_current))
                or not facts.checked_at <= datetime.now(timezone.utc) < facts.valid_until
                or actor_id in (facts.buyer_id, facts.approver_id, facts.quality_reviewer_id)):
            raise ConnectionError('qualification_unavailable')
        if len({option.dimension for option in facts.option_snapshots}) != 5:
            raise ConnectionError('source_unavailable')
        result = facts.model_dump(mode='json')
        result['option_snapshots'].sort(key=lambda item: item['dimension'])
        return result

    async def followup(self, organization, subject, operation):
        try:
            facts = ResponsibleOperator.model_validate(await prerequisite(
                self.request, 'assessment_followup', UUID(organization), UUID(subject), operation))
        except ValueError:
            raise ConnectionError('assignment_unavailable') from None
        if str(facts.organization_id) != organization or not facts.active:
            raise ConnectionError('assignment_unavailable')
        return str(facts.actor_id)

    async def request_correction(self, actor, subject, organization, operation, body, *, authority):
        from urllib.parse import quote, urlencode
        from service_app.sources import client, service_headers, bearer
        from bt_bulkheads import Unavailable
        headers = service_headers(self.request, 'catalog')
        headers['X-Service-Authorization'] = headers['Authorization']
        headers['Authorization'] = 'Bearer ' + bearer(self.request)
        headers['Idempotency-Key'] = operation
        query = urlencode({'organization_id': organization})
        response = await client(self.request, 'catalog').request('POST',
            f'/v2/customization-requests/{quote(subject, safe="")}/corrections?{query}',
            json=body, headers=headers)
        if isinstance(response, Unavailable) or response.status_code != 200:
            raise ConnectionError('correction_unavailable')
        # The write response comes from the exact actor/key/payload exchange.
        # Its generated receipt ID is distinct from the original operation key.
        acknowledgement = response.json()
        current = await authority(actor, organization, subject)
        if current['request_revision'] != body['expected_revision'] + 1:
            raise ConnectionError('correction_unavailable')
        return {'operation_id': operation, 'watch_id': current['watch_id'],
                'acknowledgement': acknowledgement}
