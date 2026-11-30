-- Restore-time read: local acknowledged facts only. No cross-service grants are implied.
CREATE FUNCTION public.service_quality_authority_v1(selected_job uuid, selected_actor uuid, selected_org uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
    SELECT jsonb_build_object(
        'job_id', selected_job, 'actor_id', selected_actor, 'organization_id', selected_org,
        'order_id', o.id, 'watch_id', o.watch_id, 'quote_id', o.quote_id,
        'quote_revision', j.quote_revision, 'custody_current', false,
        'receipt_preserved', h.receipt IS NOT NULL, 'custody_receipt',h.receipt,
        'live_authority', 'unverified',
        'unverified', jsonb_build_array('qualification','assignment','scope','accepted_quote')
    )
    FROM public.l21_brand_jobs j
    JOIN public.l08_orders o ON o.id=j.order_id AND o.organization_id=selected_org
    JOIN public.l21_brand_job_operations a ON a.job_id=j.id AND a.operation_id=j.binding->>'operation_id'
    LEFT JOIN public.l24_custody_records c ON c.order_id=o.id::text
    LEFT JOIN LATERAL (
        SELECT jsonb_build_object('id',r.result::jsonb->>'receipt_source_id', 'order_id',o.id,
            'organization_id',selected_org, 'revision',r.revision,
            'received_at',r.result::jsonb->>'last_receipt_at', 'valid',true) AS receipt
        FROM public.l24_custody_operations r
        JOIN public.l24_custody_origins g ON g.operation_id=r.operation_id
        WHERE r.order_id=o.id::text AND r.operation_id=c.body::jsonb->>'job_intake_receipt_id'
          AND r.result::jsonb->>'receipt_id'=r.operation_id
          AND r.result::jsonb->>'state'='job_received'
          AND r.result::jsonb->>'job_id'=j.id::text
          AND r.result::jsonb->>'watch_id'=o.watch_id::text
          AND r.result::jsonb->>'quote_id'=o.quote_id::text
          AND r.result::jsonb->'quote_revision'=to_jsonb(j.quote_revision)
          AND r.result::jsonb->>'receipt_source_id' IS NOT NULL
          AND r.result::jsonb->>'last_receipt_at' IS NOT NULL
    ) h ON true
    WHERE j.id=selected_job AND a.receipt->>'state'='authorized';
$$;
REVOKE ALL ON FUNCTION public.service_quality_authority_v1(uuid,uuid,uuid) FROM PUBLIC;
