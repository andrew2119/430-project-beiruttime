"""Dependency-owned budgets, no hidden retries or fallback business successes."""
import asyncio
import time
from collections import deque
from dataclasses import dataclass
from typing import Literal
import httpx


@dataclass(frozen=True)
class Unavailable:
    dependency: str
    reason: Literal['timeout', 'saturated', 'circuit_open', 'network', 'upstream']
    retry_after: float = 1.0
    status_code: int | None = None  # Headers observed, without retaining any response body.


class DependencyClient:
    """One instance per dependency per process. Saturation sheds unless the caller opts into a wait.

    With `queue_limit` and `queue_wait` set, up to `queue_limit` calls that find every place taken
    wait in arrival order for a freed place, each for at most `queue_wait` and never more than half
    its own deadline; the time spent waiting comes out of that deadline. A call that finds the queue
    full, or whose wait runs out, is saturated at once. Saturation never counts toward the circuit.
    Half-open allows exactly one probe. HTTP 4xx are domain responses, not outages.
    The invocation deadline includes body loading. Callers own response validation.
    """
    def __init__(self, dependency: str, base_url: str, *, timeout: float = 1.5,
                 concurrency: int = 8, failure_threshold: int = 3,
                 cooldown: float = 10, queue_limit: int = 0, queue_wait: float = 0,
                 transport: httpx.AsyncBaseTransport | None = None):
        if concurrency < 1 or timeout <= 0 or failure_threshold < 1 or cooldown <= 0:
            raise ValueError('Budgets must be positive')
        if queue_limit < 0 or queue_wait < 0:
            raise ValueError('Queue budgets must not be negative')
        self.dependency = dependency
        self.timeout = timeout
        self.concurrency = concurrency
        self.failure_threshold = failure_threshold
        self.cooldown = cooldown
        self.queue_limit = queue_limit
        self.queue_wait = queue_wait
        self._active = 0
        self._waiting: deque[asyncio.Future] = deque()
        self._failures = 0
        self._opened_at: float | None = None
        self._probe = False
        self.client = httpx.AsyncClient(base_url=base_url, timeout=httpx.Timeout(timeout, connect=min(.3, timeout)),
            limits=httpx.Limits(max_connections=concurrency, max_keepalive_connections=concurrency),
            transport=transport, follow_redirects=False)

    async def request(self, method: str, path: str, *, observe_failure=None, **kwargs) -> httpx.Response | Unavailable:
        if not path.startswith('/') or path.startswith('//') or httpx.URL(path).is_absolute_url:
            raise ValueError('Dependency paths must be relative to the registered origin')
        if self._circuit_refuses():
            return Unavailable(self.dependency, 'circuit_open', self.cooldown)
        arrived = time.monotonic()
        # No await between admission and increment: atomic within this event loop.
        if self._active < self.concurrency:
            self._active += 1
        else:
            if not await self._wait(min(self.queue_wait, self.timeout / 2)):
                return Unavailable(self.dependency, 'saturated')
            # The circuit may have opened while this call waited.
            if self._circuit_refuses():
                self._release()
                return Unavailable(self.dependency, 'circuit_open', self.cooldown)
        budget = self.timeout - (time.monotonic() - arrived)
        half_open = self._opened_at is not None
        if half_open:
            self._probe = True
        failed = True
        status = None
        try:
            async with asyncio.timeout(budget):
                async with self.client.stream(method, path, **kwargs) as upstream:
                    status = upstream.status_code
                    chunks, size = [], 0
                    async for chunk in upstream.aiter_bytes():
                        size += len(chunk)
                        if size > 2 * 1024 * 1024:
                            return Unavailable(self.dependency, 'upstream', status_code=status)
                        chunks.append(chunk)
                    headers = {key: value for key, value in upstream.headers.items()
                               if key.lower() not in {'content-encoding', 'content-length', 'transfer-encoding'}}
                    response = httpx.Response(upstream.status_code, headers=headers,
                        content=b''.join(chunks), request=upstream.request)
            if response.status_code >= 500 or response.status_code == 429:
                # Optional local projection of the already bounded failure response;
                # do not retain it in Unavailable, retry it or change breaker behavior.
                if observe_failure is not None:
                    observe_failure(response)
                return Unavailable(self.dependency, 'upstream', status_code=status)
            failed = False
            self._failures = 0
            self._opened_at = None
            return response
        except (TimeoutError, httpx.TimeoutException):
            return Unavailable(self.dependency, 'timeout', status_code=status)
        except httpx.HTTPError:
            return Unavailable(self.dependency, 'network', status_code=status)
        except asyncio.CancelledError:
            failed = False
            raise
        finally:
            self._release()
            self._probe = False
            if failed:
                self._failures += 1
                if half_open or self._failures >= self.failure_threshold:
                    self._opened_at = time.monotonic()

    def _circuit_refuses(self) -> bool:
        return self._opened_at is not None and (time.monotonic() - self._opened_at < self.cooldown or self._probe)

    async def _wait(self, wait: float) -> bool:
        """Wait in arrival order for a freed place; True once one is handed over."""
        if len(self._waiting) >= self.queue_limit or wait <= 0:
            return False
        place = asyncio.get_running_loop().create_future()
        self._waiting.append(place)
        try:
            await asyncio.wait_for(asyncio.shield(place), wait)
        except BaseException as error:
            if place.done():
                # The place arrived just as the wait ended: pass it on rather than lose it.
                self._release()
            else:
                place.cancel()
                self._waiting.remove(place)
            if isinstance(error, TimeoutError):
                return False
            raise
        return True

    def _release(self) -> None:
        # Hand a freed place straight to the oldest waiting call so a new arrival cannot take it first.
        while self._waiting:
            place = self._waiting.popleft()
            if not place.done():
                place.set_result(None)
                return
        self._active -= 1

    async def aclose(self) -> None:
        await self.client.aclose()
