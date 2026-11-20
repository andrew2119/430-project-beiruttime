"""Bound command decoding before model validation."""

from fastapi import HTTPException
from pydantic import TypeAdapter, ValidationError


async def command_body(request, model, *, limit=8192):
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > limit:
            raise HTTPException(413, detail='command_too_large')
    try:
        return TypeAdapter(model).validate_json(body)
    except ValidationError:
        raise HTTPException(422, detail='invalid_command') from None
