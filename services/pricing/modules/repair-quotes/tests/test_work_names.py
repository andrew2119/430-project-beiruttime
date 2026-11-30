"""A member who only works jobs reads the names of an agreed price's work, never its money or customer."""
import json
from uuid import uuid4

import pytest
from bt_contracts_core.errors import AccessDenied
from bt_runtime.principal import CurrentPrincipal
from service_app.assessed import access, work_names

ORGANIZATION, LINE = uuid4(), uuid4()


def member(*permissions, organization=ORGANIZATION):
    return CurrentPrincipal(
        actor={'subject_id': uuid4(), 'session_id': 'test', 'organization_id': organization}, roles=['dealer'],
        organizations=[organization], organization_grants=[
            {'organization_id': organization, 'permissions': list(permissions), 'roles': ['dealer']}])


def price(state='accepted'):
    return {'id': uuid4(), 'organization_id': ORGANIZATION, 'buyer_id': uuid4(), 'state': state, 'snapshot': json.dumps(
        {'lines': [{'id': str(LINE), 'label': 'Movement service', 'kind': 'labor', 'mandatory': True,
                    'amount_minor': 14000}], 'diagnosis': 'The seals are worn.', 'buyer_id': str(uuid4())})}


def test_jobs_only_member_reads_the_agreed_work_names_and_nothing_else():
    row, worker = price(), member('business.jobs.write')
    with pytest.raises(AccessDenied):
        access(row, worker)
    assert work_names(row, worker) == {'id': str(row['id']), 'lines': [{'id': str(LINE), 'label': 'Movement service'}]}


@pytest.mark.parametrize('state', ['issued', 'superseded', 'declined_return_held'])
def test_a_price_that_was_not_agreed_names_nothing(state):
    with pytest.raises(AccessDenied):
        work_names(price(state), member('business.jobs.write'))


def test_no_other_permission_or_business_reads_the_names():
    for person in (member('business.stock.write'), member('business.jobs.write', organization=uuid4())):
        with pytest.raises(AccessDenied):
            work_names(price(), person)
