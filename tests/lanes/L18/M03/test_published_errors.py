"""The published listing-questions contract names every error the service answers with."""
import json
from pathlib import Path

from test_adapter import routes

CONTRACT = Path(__file__).resolve().parents[4] / 'packages/contracts-comms/listing-questions/contract.json'


def test_the_contract_lists_exactly_the_errors_the_routes_answer_with():
    errors = json.loads(CONTRACT.read_text())['errors']
    assert len(errors) == len(set(errors))
    assert set(errors) == set(routes.ERRORS)
    assert 'answer_refused' in errors
