"""Project only bounded call evidence, never a request or response body."""
import re
from urllib.parse import urlsplit


class MissingCapability(RuntimeError):
    pass


class FailedExchange(MissingCapability):
    def __init__(self, reason, call, *, assertion=False):
        super().__init__(reason)
        self.call = call
        self.assertion = assertion


def call_evidence(service, method, target, response=None):
    if not re.fullmatch(r'[a-z][a-z0-9-]{0,39}', service):
        return None
    if method not in ('GET', 'POST', 'PUT', 'PATCH', 'DELETE'):
        return None
    path = urlsplit(target).path
    if not re.fullmatch(r'/(?!/)[A-Za-z0-9/_.~-]{0,239}', path):
        return None
    request_id = response.headers.get('x-request-id', '') if response is not None else ''
    return {'service': service, 'method': method, 'route': path,
            'status': response.status_code if response is not None else None,
            'request_id': request_id if re.fullmatch(r'[a-zA-Z0-9_-]{1,100}', request_id) else None}


def http_failure(service, response, call):
    return FailedExchange(f'{service}_http_{response.status_code}', call,
                          assertion=response.status_code not in (429, 502, 503, 504))


def failure_fields(error):
    assertion = (error.assertion if isinstance(error, FailedExchange)
                 else not isinstance(error, (MissingCapability, TimeoutError)))
    return {'failure_kind': 'assertion_failure' if assertion else 'incomplete_prerequisite',
            'failing_call': error.call if isinstance(error, FailedExchange) else None}


def leading_failure(failures):
    # The presence of diagnostics must not depend on concurrent task finish order.
    ordered = [failures[key] for key in sorted(failures)]
    return next((error for error in ordered if isinstance(error, FailedExchange) and error.call),
                ordered[0] if ordered else None)
