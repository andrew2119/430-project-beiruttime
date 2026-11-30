CREATE TABLE authorized_work_contexts (
    token bigint GENERATED ALWAYS AS IDENTITY (START WITH 4294967296 MAXVALUE 9007199254740991) PRIMARY KEY,
    subject uuid NOT NULL,
    actor uuid NOT NULL,
    organization uuid NOT NULL,
    revision integer NOT NULL CHECK(revision >= 0),
    scope_revision integer NOT NULL CHECK(scope_revision > 0),
    assignment_revision integer NOT NULL CHECK(assignment_revision > 0),
    UNIQUE (subject, actor, organization, revision, scope_revision, assignment_revision)
);
