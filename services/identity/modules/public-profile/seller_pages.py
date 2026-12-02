"""Which public seller page exists for the ids a watch states, asked once and always answered."""
import re
from functools import partial
from uuid import uuid4
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from .facts import current_facts
from .profile import read_profile

SUBJECT = re.compile(r"[a-zA-Z0-9-]{1,80}")


def create_router(provider=None):
    """`provider` replaces the identity records in tests."""
    router = APIRouter(prefix="/v1/public-seller-pages")

    @router.get("")
    async def which(request: Request, business: str | None = None, account: str | None = None):
        """The business page is preferred, then the account page; an id with no page, or not an id at all, has none.

        Only a failure to read the records is not an answer, so only that is answered with an error.
        """
        source = provider or partial(current_facts, request.app.state.pool)
        found = None
        for side, subject in (("business", business), ("account", account)):
            if not subject or not SUBJECT.fullmatch(subject):
                continue
            state = (await read_profile(source, subject, str(uuid4())))["state"]
            if state == "ready":
                found = (side, subject)
                break
            if state not in ("denied", "pending"):
                return JSONResponse({"code": "unavailable"}, status_code=503, headers={"Cache-Control": "no-store"})
        body = {"schema_version": "public-seller-page.v1", "page": found[0] if found else None, "id": found[1] if found else None}
        return JSONResponse(body, headers={"Cache-Control": "no-store"})

    return router


router = create_router()
