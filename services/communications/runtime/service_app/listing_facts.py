"""Public listing facts, read from the services that own them. Nothing read here is private."""
import asyncio
from urllib.parse import quote

from bt_bulkheads import Unavailable

# The owning service answered that the record is not public. None means it could not be read now.
ABSENT = object()


class PublicFacts:
    """Reads wait their turn instead of being shed by the shared client limits."""

    def __init__(self, state):
        self.state = state
        self.lanes = {}

    async def _read(self, service, path, params=None, absent=(404,)):
        client = getattr(self.state, service, None)
        if client is None:
            return None
        # One below the client limit, so a signed-in request is never refused because of a background pass.
        lane = self.lanes.setdefault(service, asyncio.Semaphore(2 if service == 'identity' else 3))
        async with lane:
            response = await client.request('GET', path, params=params)
        if isinstance(response, Unavailable):
            return None
        if response.status_code in absent:
            return ABSENT
        if response.status_code != 200:
            return None
        try:
            body = response.json()
        except ValueError:
            return None
        return body if isinstance(body, dict) else None

    async def search(self, **filters):
        """Available public listings that satisfy the filters, or None."""
        params = {key: value for key, value in filters.items() if value not in (None, '')}
        body = await self._read('catalog', '/v1/discovery/watches', params)
        if not isinstance(body, dict) or not isinstance(body.get('items'), list):
            return None
        return [item for item in body['items'] if isinstance(item, dict) and isinstance(item.get('id'), str)]

    async def watch(self, listing_id):
        return await self._read('catalog', '/v1/discovery/watches/' + quote(listing_id, safe=''))

    async def auction(self, listing_id):
        body = await self._read('catalog', '/v1/discovery/watches/' + quote(listing_id, safe='') + '/auction')
        snapshot = body.get('snapshot') if isinstance(body, dict) else None
        return snapshot if isinstance(snapshot, dict) else None

    async def listing(self, listing_id):
        return await self._read('catalog', '/v1/listings/' + quote(listing_id, safe=''))

    async def publication(self, listing_id):
        return await self._read('catalog', '/v1/listings/' + quote(listing_id, safe='') + '/publication')

    async def sale(self, listing_id):
        return await self._read('orders', '/v1/listings/' + quote(listing_id, safe='') + '/sale')

    async def profile(self, subject_id):
        # Identity refuses a profile whose name may not be public; that is an answer, not a failed read.
        return await self._read('identity', '/v1/public-profiles/' + quote(subject_id, safe=''), absent=(403, 404))


def public_facts(app):
    facts = getattr(app.state, 'public_facts', None)
    if facts is None:
        facts = app.state.public_facts = PublicFacts(app.state)
    return facts


async def every(stop, seconds, work, log):
    """Run one bounded pass at a time until asked to stop; a failed pass is retried on the next turn."""
    while not stop.is_set():
        try:
            await work()
        except asyncio.CancelledError:
            raise
        except Exception:
            log.warning('background pass failed', exc_info=True)
        try:
            await asyncio.wait_for(stop.wait(), timeout=seconds)
        except TimeoutError:
            pass
