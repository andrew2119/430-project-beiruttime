-- Deployment supplies the current permitted duty roster; no synthetic owner is created.
CREATE TABLE moderation_duty_operators (
 operator_id uuid PRIMARY KEY
);
INSERT INTO moderation_duty_operators(operator_id)
 SELECT DISTINCT value::uuid
 FROM unnest(string_to_array(current_setting('trust.moderation_duty_operators', true), ',')) AS value
 WHERE trim(value)<>'';
UPDATE moderation_cases AS cases
 SET responsible_operator=coalesce(responsible_operator,(SELECT operator_id FROM moderation_duty_operators
     WHERE operator_id<>cases.reporter_id AND operator_id<>cases.subject_id
     ORDER BY operator_id LIMIT 1)),
     next_action=coalesce(next_action,'Arrange independent review / ترتيب مراجعة مستقلة');
-- Missing or conflicting coverage blocks migration rather than inventing responsibility.
ALTER TABLE moderation_cases ALTER COLUMN responsible_operator SET NOT NULL;
ALTER TABLE moderation_cases ALTER COLUMN next_action SET NOT NULL;
ALTER TABLE moderation_cases ADD CONSTRAINT moderation_responsibility_independent
 CHECK(responsible_operator<>reporter_id AND responsible_operator<>subject_id);
ALTER TABLE moderation_cases ADD CONSTRAINT moderation_next_action_required
 CHECK(length(trim(next_action))>=3);
