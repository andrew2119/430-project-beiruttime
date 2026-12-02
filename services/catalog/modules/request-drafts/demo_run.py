"""Demo-only: the one unsent request draft a Lab story run's own buyer sends at step 27.

A story started with the Lab button has its own buyer. Once that buyer has saved a design (step 26), the Lab calls
this route with the buyer's own sign-in and the buyer gets exactly one unsent draft labelled "Sample watch for the
Lab walk", bound to the saved design, written by the same code the shared demo set's setup run uses
(service_app.demo_request_draft). It adds no table and changes no existing behaviour.

It answers 404 unless BT_ENVIRONMENT is `demo` and the name is a run's. Only that run's own buyer may call it.
With no saved design yet it says to try later and writes nothing. Repeating the call finds the same draft and
writes nothing.
"""
import os
import re
from fastapi import APIRouter, HTTPException, Request
from bt_contracts_core.errors import AccessDenied, PublicError
from bt_runtime import demo_seed
from service_app import demo_request_draft
from .dependencies import principal

router = APIRouter()
RUN = re.compile(r'^run-[0-9a-f]{8}$')


@router.post('/v1/demo-runs/{run}/request-draft')
async def run_request_draft(run: str, request: Request):
    if os.getenv('BT_ENVIRONMENT') != 'demo' or not RUN.fullmatch(run):
        raise HTTPException(404)
    person = await principal(request)
    if person.actor.subject_id != demo_seed.account(run, 'buyer').id:
        raise AccessDenied('This sign-in is not the buyer of this run')
    try:
        return await demo_request_draft.run(request.app.state.pool, run)
    except demo_request_draft.NoDesign:
        raise PublicError('try_later', 'Save your design first, then come back to this step.', status=409) from None
    except demo_request_draft.Refused:
        raise PublicError('try_later', 'The sample draft could not be made yet, try again in a moment.', status=503) from None
