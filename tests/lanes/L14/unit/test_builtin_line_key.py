"""The service's own labour line is named by builtin_key; a typed line of kind labor never is."""
import pytest
from pydantic import ValidationError
from bt_contracts.pricing.quotes.assessed import AssessedLine, AssessedScopeLine

LINE_ID = '00000000-0000-4000-8000-000000000009'
TYPED = {'id': LINE_ID, 'label': 'Workshop labor', 'kind': 'labor', 'mandatory': True, 'part_reference': None}


def test_a_typed_labour_line_carries_no_key():
    assert AssessedScopeLine.model_validate(TYPED).model_dump(mode='json')['builtin_key'] is None


def test_the_services_own_labour_line_keeps_its_key_through_the_scope_and_the_quote():
    own = {**TYPED, 'builtin_key': 'workshop_labor'}
    assert AssessedScopeLine.model_validate(own).model_dump(mode='json')['builtin_key'] == 'workshop_labor'
    assert AssessedLine.model_validate({**own, 'amount_minor': 15000}).builtin_key == 'workshop_labor'


def test_no_other_key_is_accepted():
    with pytest.raises(ValidationError):
        AssessedScopeLine.model_validate({**TYPED, 'builtin_key': 'anything_else'})
