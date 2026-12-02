-- The demo set's published catalogue (bt_runtime.demo_catalogue) is listed by each selling profile's made-up staff
-- member, so Identity's seed now sends a signed handoff for each of those listers too, naming their account and
-- the profile business they list for. L03_0003 and L03_0004 are applied and their checksums recorded, so this step
-- widens the holder checks of the receipt and mark tables to those holders, lets every holder but the private
-- seller name a business, and replaces the receipt function in place with the same body and nine more pinned
-- tuples. Removal is unchanged: it deletes only the receipts and ingress entries the function recorded.
DO $$
DECLARE item record;
BEGIN
 FOR item IN SELECT c.conrelid::regclass AS relation, c.conname FROM pg_constraint c
   WHERE c.conrelid IN ('demo_seed_handoffs'::regclass, 'demo_seed_handoff_marks'::regclass) AND c.contype = 'c'
     AND pg_get_constraintdef(c.oid) LIKE '%holder%' LOOP
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', item.relation, item.conname);
 END LOOP;
END $$;
ALTER TABLE demo_seed_handoffs
 ADD CONSTRAINT demo_seed_handoffs_holder CHECK (holder IN ('seller', 'staff', 'sales-staff', 'service-staff', 'atamian-staff', 'avant-staff', 'chronaq-staff',
  'chronora-staff', 'mouawad-staff', 'tabbah-staff', 'tedoro-staff')),
 ADD CONSTRAINT demo_seed_handoffs_business CHECK ((holder <> 'seller') = (business_id IS NOT NULL));
ALTER TABLE demo_seed_handoff_marks
 ADD CONSTRAINT demo_seed_handoff_marks_holder CHECK (holder IN ('seller', 'staff', 'sales-staff', 'service-staff', 'atamian-staff', 'avant-staff', 'chronaq-staff',
  'chronora-staff', 'mouawad-staff', 'tabbah-staff', 'tedoro-staff'));
CREATE OR REPLACE FUNCTION demo_seed_receive(received_event uuid, set_name text, holder_name text, subject uuid, business uuid,
                                  handoff_state text, issued timestamptz, handoff_seq bigint,
                                  handoff_assertion text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET "TimeZone" = 'UTC'
SET "DateStyle" = 'ISO, YMD'
AS $$
DECLARE
 seed_key text;
 claimed uuid;
BEGIN
 IF NOT pg_try_advisory_xact_lock_shared(hashtextextended('demo-seed', 0)) THEN
  RAISE EXCEPTION 'A demo seed removal is running' USING ERRCODE = '55P03';
 END IF;
 IF handoff_state IS NULL OR handoff_state NOT IN ('ready', 'withdrawn') OR issued IS NULL
     OR handoff_seq IS NULL OR handoff_seq < 1
     OR handoff_assertion IS NULL OR length(handoff_assertion) NOT BETWEEN 1 AND 4096 OR NOT EXISTS (
     SELECT 1 FROM (VALUES
       ('demo', 'seller', 'b8151b1f-a571-55cf-9b20-0d266c309882'::uuid, NULL::uuid),
       ('demo', 'staff', '27fe364e-a31a-5e87-bd1b-5849dd4a217c'::uuid, '5a39864f-1ad9-5383-9a7b-d4f2e2425f0e'::uuid),
       ('demo', 'sales-staff', 'de3f9f16-8eab-5e30-9d59-669d63cbfd1e'::uuid, '4d55a3ed-99d8-5bac-b9be-761ec63bda3d'::uuid),
       ('demo', 'service-staff', 'ad08e1d8-e95a-51c6-be08-6943bf24f648'::uuid, 'cf8cd6ed-2807-5d90-9845-0eb928288245'::uuid),
       ('demo', 'atamian-staff', '1e8f20c7-1f68-5b49-afac-151a2a2b402f'::uuid, '3bc6d4da-795f-5563-be56-ae7b8bddc58a'::uuid),
       ('demo', 'avant-staff', '85681411-d34c-5cd6-a938-92fa96dd45ab'::uuid, 'ce1cc689-2509-583c-b68c-43957df9c247'::uuid),
       ('demo', 'chronaq-staff', 'b373c309-e794-5708-95f8-d865ac7af965'::uuid, 'fa7a47ed-a18a-555f-8703-3b0cbaeaadff'::uuid),
       ('demo', 'chronora-staff', 'de56f8ff-f51c-5854-bb4d-55b78d8ec7ee'::uuid, 'd1d52f75-2e12-5f79-a912-bd1817a0b9f2'::uuid),
       ('demo', 'mouawad-staff', 'a2cd3210-4905-50d6-9279-1e65c848ed5f'::uuid, 'e78a5679-b3ac-5b41-a23a-429c8fcf621b'::uuid),
       ('demo', 'tabbah-staff', '591b5e0b-03c4-564c-be13-f4f89855e480'::uuid, '86f00473-c270-5372-91a3-daffdf452178'::uuid),
       ('demo', 'tedoro-staff', 'f1feb68d-5593-5dc8-8aa6-b0de4d2221e0'::uuid, '888d75c9-affa-5c3e-a4f6-c16de7206926'::uuid),
       ('click-test', 'seller', '9489caa0-ab50-5674-bd38-dd896d3d5f72'::uuid, NULL::uuid),
       ('click-test', 'staff', '2b35cdec-1c4c-5196-a772-b7db3c3e7400'::uuid, 'fe3eea0b-92f2-5c16-9b01-9a0fd0e54f13'::uuid)
     ) AS pinned (pinned_set, pinned_holder, pinned_subject, pinned_business)
     WHERE pinned_set = set_name AND pinned_holder = holder_name AND pinned_subject = subject
       AND pinned_business IS NOT DISTINCT FROM business) THEN
  RAISE EXCEPTION 'Not a demo seed handoff' USING ERRCODE = '22023';
 END IF;
 IF NOT pg_try_advisory_xact_lock(hashtextextended('demo-seed-handoff:' || set_name || ':' || holder_name, 0)) THEN
  RAISE EXCEPTION 'A demo seed step is checking this holder' USING ERRCODE = '55P03';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM inbox WHERE consumer = 'catalog.moderation.v1' AND event_id = received_event
     AND xmin::text::bigint = pg_current_xact_id()::text::bigint % 4294967296) THEN
  RAISE EXCEPTION 'A handoff is received only through the event ingress' USING ERRCODE = '22023';
 END IF;
 SELECT h.event_id INTO claimed FROM demo_seed_handoffs h
  WHERE h.sample_set = set_name AND h.holder = holder_name AND h.seq = handoff_seq;
 IF claimed IS NOT NULL AND claimed <> received_event THEN
  RAISE EXCEPTION 'Another handoff holds this order' USING ERRCODE = '22023';
 END IF;
 INSERT INTO demo_seed_handoffs (event_id, sample_set, holder, subject_id, business_id, state, seq, issued_at,
                                 assertion)
 VALUES (received_event, set_name, holder_name, subject, business, handoff_state, handoff_seq, issued,
         handoff_assertion)
 ON CONFLICT (event_id) DO NOTHING;
 IF NOT FOUND THEN
  RETURN;
 END IF;
 INSERT INTO demo_seed_handoff_marks AS m (sample_set, holder, seq, event_id)
 VALUES (set_name, holder_name, handoff_seq, received_event)
 ON CONFLICT (sample_set, holder) DO UPDATE SET seq = excluded.seq, event_id = excluded.event_id
 WHERE m.seq < excluded.seq;
 seed_key := 'DEMO-SEED-' || upper(set_name) || '-HANDOFF-' || upper(holder_name);
 -- An earlier entry at the same key is stale, since a row could be inserted there: replace it, as record() does.
 DELETE FROM demo_seed_rows WHERE (table_name, row_key) IN (
  ('demo_seed_handoffs', jsonb_build_object('event_id', received_event::text)),
  ('inbox', jsonb_build_object('consumer', 'catalog.moderation.v1', 'event_id', received_event::text)));
 INSERT INTO demo_seed_rows (demo_key, table_name, row_key, born)
 SELECT seed_key, 'demo_seed_handoffs', jsonb_build_object('event_id', h.event_id::text),
  'created:' || coalesce(to_char(h.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), '')
 FROM demo_seed_handoffs h WHERE h.event_id = received_event;
 INSERT INTO demo_seed_rows (demo_key, table_name, row_key, born)
 SELECT seed_key, 'inbox', jsonb_build_object('consumer', i.consumer, 'event_id', i.event_id::text),
  'created:' || coalesce(to_char(i.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), '')
 FROM inbox i WHERE i.consumer = 'catalog.moderation.v1' AND i.event_id = received_event;
END $$;
