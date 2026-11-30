"""Authenticate scoped Communications reads."""

import jwt
from fastapi import HTTPException, Request


async def communications(request: Request):
    settings = request.app.state.settings
    if not settings.service_auth_public_key:
        raise HTTPException(503)
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        raise HTTPException(401)
    try:
        claims = jwt.decode(token, settings.service_auth_public_key, algorithms=['RS256'],
                            issuer=settings.auth_issuer, audience='catalog',
                            options={'require': ['exp', 'iat', 'iss', 'aud', 'sub', 'type']})
    except jwt.InvalidTokenError:
        raise HTTPException(401) from None
    if claims['type'] != 'service' or claims['sub'] != 'communications':
        raise HTTPException(403)
