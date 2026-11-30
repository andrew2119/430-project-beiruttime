"""Switches bracelet fit on: the customer's saved service choice is the authority."""
import importlib.util
from pathlib import Path

from fastapi import APIRouter, Depends, Request

from .routes import router as fit_router

_spec = importlib.util.spec_from_file_location(
    'bt_care_cases_shared', Path(__file__).parents[1] / 'care-cases' / 'shared.py')
_shared = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_shared)
cases, identity = _shared.load('case'), _shared.load('identity')


async def authority(request, tx, subject, watch, organization):
    """A customer records fit only on the open request with the business they chose.

    The share lock holds that choice until the caller's transaction ends.
    """
    person = await identity.customer(request)
    actor = person.actor.subject_id
    case = await cases.current_case(tx, actor, lock=True)
    allowed = (case is not None and case.offers('bracelet_fit') and subject == actor
               and case.watch_id == watch and case.organization_id == organization
               and await identity.official_business(request, organization) is not None)
    return actor, {'actor_id': str(actor), 'subject_id': str(subject), 'watch_id': str(watch),
                   'organization_id': str(organization), 'allowed': allowed,
                   'source_revision': case.revision if case else 1}


async def switched_on(request: Request):
    if getattr(request.app.state, 'fit_measurement_authority', None) is None:
        request.app.state.fit_measurement_authority = authority


router = APIRouter(dependencies=[Depends(switched_on)])
router.include_router(fit_router)
