-- Gives each current platform operator the private inspection, listing question and dispute
-- review permissions they lack, one new platform-level grant row per permission. A current
-- operator is an active account with an unrevoked platform operator grant.
-- Add only: no existing row changes and no access revision moves. An environment without
-- operators, or a second run, adds nothing.
-- Each audit row names the grant it added, all under one request id and the action
-- operator.permission.grant. A caller can send that request id with their own request, so the
-- way back, a later migration that sets revoked_at on exactly those grants, selects audit rows
-- by both the request id and the action.
WITH wanted(permission) AS (
    VALUES ('private-inspection.perform'), ('listing-questions.moderate'), ('disputes.review')
), operators AS (
    SELECT DISTINCT held.subject_id
    FROM identity_access_grants held
    JOIN identity_accounts account ON account.id = held.subject_id
    WHERE held.organization_id IS NULL AND held.role = 'operator' AND held.revoked_at IS NULL
        AND account.status = 'active'
), missing AS (
    SELECT gen_random_uuid() AS grant_id, operators.subject_id, wanted.permission
    FROM operators CROSS JOIN wanted
    WHERE NOT EXISTS (SELECT 1 FROM identity_access_grants held
        WHERE held.subject_id = operators.subject_id AND held.organization_id IS NULL
            AND held.revoked_at IS NULL AND wanted.permission = ANY(held.permissions))
), added AS (
    INSERT INTO identity_access_grants (id, subject_id, role, permissions)
    SELECT grant_id, subject_id, 'operator', ARRAY[permission] FROM missing
    RETURNING id
)
INSERT INTO identity_security_audit (id, actor_id, resource_id, action, outcome, request_id)
SELECT gen_random_uuid(), NULL, id, 'operator.permission.grant', 'accepted', 'operator-service-permissions-v1'
FROM added;
