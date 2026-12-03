-- Lets a sample link session hold the demo set's brand assessor (Nadim Azar), a made-up member of the customization
-- brand, so the Lab's brand steps sign in as the brand's own team and not as the run's shop staff.
-- Widens the role check only: no row changes, and running it again changes nothing.
ALTER TABLE identity_demo_sessions DROP CONSTRAINT IF EXISTS identity_demo_sessions_role_check;
ALTER TABLE identity_demo_sessions ADD CONSTRAINT identity_demo_sessions_role_check
 CHECK(role IN ('buyer','seller','staff','operator','rival','approver','brand-staff'));
