"""Mounts listing questions on the service's database, current identity and the catalog's published listing."""
from uuid import UUID
from bt_bulkheads import Unavailable
from bt_contracts_core.errors import AccessDenied
from bt_runtime.principal import current_principal
from .model import Questions, Rejected
from .routes import build_router

# Held only by platform operators: review and hide listing questions, and nothing else.
MODERATE = 'listing-questions.moderate'


async def authenticate(request):
    """A visitor without a session is None; a session is checked with identity on every request."""
    scheme, _, token = request.headers.get('Authorization', '').partition(' ')
    if not scheme and not token:
        return None
    if scheme.lower() != 'bearer' or not token or len(token) > 8192:
        return {}
    try:
        principal = await current_principal(request.app.state.identity, token, getattr(request.state, 'request_id', ''))
    except AccessDenied:
        raise Rejected('denied') from None
    except (ValueError, TypeError):
        raise OSError('identity answer unreadable') from None
    if isinstance(principal, Unavailable):
        raise OSError('identity unavailable')
    organization = principal.actor.organization_id
    # Moderation is a platform permission, so it never applies inside a business session.
    request.state.question_moderator = organization is None and MODERATE in principal.permissions
    return {'actor_id': str(principal.actor.subject_id), 'organization_id': str(organization) if organization else None}


def authority_for(request):
    catalog = getattr(request.app.state, 'catalog', None)
    request_id = getattr(request.state, 'request_id', '')

    async def authority(actor, organization, listing):
        try:
            key = str(UUID(listing))
        except ValueError:
            return {'allowed': False}
        if catalog is None:
            raise OSError('catalog unavailable')
        response = await catalog.request('GET', f'/v1/listings/{key}/publication', headers={'X-Request-ID': request_id})
        if isinstance(response, Unavailable):
            raise OSError('catalog unavailable')
        if response.status_code in (404, 422):
            return {'allowed': False}
        if response.status_code != 200:
            raise OSError('catalog unavailable')
        try:
            body = response.json()
        except ValueError:
            raise OSError('catalog answer unreadable') from None
        if not isinstance(body, dict) or body.get('id') != key or body.get('status') != 'published':
            raise OSError('catalog answer unreadable')
        watch, seller, revision, owner = body.get('physical_watch_id'), body.get('seller_id'), body.get('revision'), body.get('organization_id')
        if not isinstance(watch, str) or not isinstance(seller, str) or type(revision) is not int or not (owner is None or isinstance(owner, str)):
            raise OSError('catalog answer unreadable')
        # A business session reads and answers only its own business's listings.
        if organization is not None and organization != owner:
            return {'allowed': False}
        signed_in = isinstance(actor, str) and bool(actor)
        selling = signed_in and actor == seller and organization == owner
        moderating = signed_in and organization is None and getattr(request.state, 'question_moderator', False) is True
        return {'allowed': True, 'watch_id': watch, 'revision': revision, 'seller_id': seller,
                'can_ask': signed_in and organization is None and actor != seller, 'can_answer': selling, 'can_report': signed_in,
                'assigned_moderator': moderating, 'moderates_listing': moderating, 'assigned_question_ids': []}

    return authority


async def built_in_check(text, kind):
    """The built-in check runs first and holds contact details, links and identity-document words; what it passes is published."""
    return True


def store_for(request):
    # What the built-in check holds stays unpublished and hidden; no review queue is connected.
    return Questions(request.app.state.pool, authority_for(request), assessment=built_in_check)


router = build_router(store_for, authenticate)
