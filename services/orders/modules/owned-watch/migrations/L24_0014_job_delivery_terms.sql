CREATE TABLE l24_job_delivery_terms (
    assessment_order_id uuid PRIMARY KEY REFERENCES l24_maintenance_assessments(order_id),
    operation_id uuid NOT NULL UNIQUE REFERENCES l24_maintenance_assessments(operation_id),
    source_revision bigint NOT NULL DEFAULT 1 CHECK(source_revision=1),
    terms jsonb NOT NULL CHECK (jsonb_typeof(terms)='object')
);
CREATE TRIGGER l24_job_delivery_terms_immutable BEFORE UPDATE OR DELETE ON l24_job_delivery_terms
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();

CREATE TABLE l24_paid_assessment_case_links (
    case_id uuid NOT NULL,
    case_revision bigint NOT NULL CHECK(case_revision>0),
    assessment_order_id uuid NOT NULL REFERENCES l24_maintenance_assessments(order_id),
    assessment_posting_id uuid NOT NULL REFERENCES l13_journal_postings(id),
    PRIMARY KEY(case_id,case_revision)
);
CREATE TRIGGER l24_paid_assessment_case_link_immutable BEFORE UPDATE OR DELETE ON l24_paid_assessment_case_links
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();
