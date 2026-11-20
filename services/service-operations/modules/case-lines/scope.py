"""Scope changes always invalidate previous acceptance."""
def current_acceptance(scope, acceptance):
    return bool(acceptance and acceptance['request_id'] == scope.request_id
        and acceptance['request_revision'] == scope.request_revision
        and acceptance['scope_revision'] == scope.revision
        and set(acceptance['line_ids']) == set(scope.accepted_line_ids)
        and scope.accepted_total() == acceptance['total_minor'])
