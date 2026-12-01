-- Lets a sample link session hold the demo set's brand approver, the one made-up shop staff member a
-- sample tab enters, so the Lab's approval step signs in as the request's approver and not its assessor.
-- Widens the role check only: no row changes, and running it again changes nothing.
ALTER TABLE identity_demo_sessions DROP CONSTRAINT IF EXISTS identity_demo_sessions_role_check;
ALTER TABLE identity_demo_sessions ADD CONSTRAINT identity_demo_sessions_role_check
 CHECK(role IN ('buyer','seller','staff','operator','rival','approver'));
