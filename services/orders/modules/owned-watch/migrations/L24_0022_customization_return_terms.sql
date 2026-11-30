CREATE TABLE l24_customization_return_acceptances (
    buyer_id uuid NOT NULL,
    operation_key text NOT NULL CHECK(length(operation_key) BETWEEN 1 AND 100),
    order_id uuid NOT NULL,
    command jsonb NOT NULL CHECK(jsonb_typeof(command)='object'),
    collection_site jsonb,
    CHECK ((command->'terms'->>'mode'='collect' AND jsonb_typeof(collection_site)='object' AND collection_site IS NOT NULL)
        OR (command->'terms'->>'mode'='deliver' AND collection_site IS NULL)),
    PRIMARY KEY(buyer_id,operation_key)
);
CREATE TRIGGER l24_customization_return_acceptance_immutable BEFORE UPDATE OR DELETE ON l24_customization_return_acceptances
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();

CREATE TABLE l24_customization_return_terms (
    order_id uuid PRIMARY KEY REFERENCES l08_orders(id),
    buyer_id uuid NOT NULL,
    operation_key text NOT NULL,
    source_revision bigint NOT NULL CHECK(source_revision=1),
    execution_watch_revision bigint NOT NULL CHECK(execution_watch_revision>1),
    anchor jsonb NOT NULL CHECK(jsonb_typeof(anchor)='object' AND anchor ? 'kind'),
    UNIQUE(buyer_id,operation_key),
    FOREIGN KEY(buyer_id,operation_key) REFERENCES l24_customization_return_acceptances(buyer_id,operation_key)
);
CREATE TRIGGER l24_customization_return_terms_immutable BEFORE UPDATE OR DELETE ON l24_customization_return_terms
 FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();

-- Changes in delivery/acknowledgement state do not rewrite original seller custody.
CREATE TRIGGER l24_customization_seller_origin_immutable BEFORE UPDATE OF operation_id,request_id,request_revision,
 buyer_id,brand_id,watch_id,watch_revision,source_revision,seller_actor_id,request,command OR DELETE
 ON l24_customization_seller_bases FOR EACH ROW EXECUTE FUNCTION l13_release_receipt_immutable();
