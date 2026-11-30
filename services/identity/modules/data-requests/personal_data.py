"""Redact personal Identity records while retaining durable operation and review IDs."""
from uuid import UUID

from .exports import invalidate_personal_exports


async def redact(tx, subject):
    subject = UUID(subject)
    await tx.fetchval('SELECT id FROM identity_accounts WHERE id=$1 FOR UPDATE', subject)
    await invalidate_personal_exports(tx, subject)
    # The sign-in address is shared with memberships outside personal scope.
    keep_sign_in = await tx.fetchval("""SELECT EXISTS (
        SELECT 1 FROM l02_memberships m JOIN l02_businesses b ON b.id=m.business_id
        WHERE m.subject_id=$1 AND m.state IN ('active','suspended') AND b.state='active'
    )""", subject)
    await tx.execute("""UPDATE identity_accounts
        SET email=CASE WHEN $2 THEN email ELSE 'redacted:' || id::text END,
            display_name='Redacted', access_revision=access_revision+1
        WHERE id=$1 AND (display_name<>'Redacted' OR (NOT $2 AND email<>'redacted:' || id::text))""",
        subject, keep_sign_in)
    await tx.execute("""UPDATE identity_private_applications
        SET identity_name='',contact='',payout_reference='DEMO-redacted',reason=''
        WHERE subject_id=$1
        AND (identity_name,contact,payout_reference,reason) IS DISTINCT FROM ('','','DEMO-redacted','')""", subject)
    await tx.execute("""UPDATE identity_private_operations SET result=jsonb_set(result,'{application}',
        (result->'application') || jsonb_build_object('identity_name','','contact','',
                                                     'payout_reference','DEMO-redacted','reason',''))
        WHERE subject_id=$1 AND jsonb_typeof(result->'application')='object'""", subject)
    await tx.execute("""UPDATE l02_contacts
        SET email=NULL,phone=NULL,email_verified_at=NULL,phone_verified_at=NULL,
            email_sample=false,phone_sample=false,revision=revision+1,updated_at=clock_timestamp()
        WHERE subject_id=$1 AND (email IS NOT NULL OR phone IS NOT NULL
            OR email_verified_at IS NOT NULL OR phone_verified_at IS NOT NULL OR email_sample OR phone_sample)""", subject)
    await tx.execute('DELETE FROM l02_contact_challenges WHERE subject_id=$1', subject)
    await tx.execute("""DELETE FROM identity_reauth_proofs WHERE subject_id=$1 AND purpose='contact-change'""", subject)
    await tx.execute("""UPDATE l02_contact_operations SET result=result || jsonb_build_object(
            'email',NULL::text,'phone',NULL::text,'email_verified',false,'phone_verified',false,
            'email_sample',false,'phone_sample',false)
        WHERE subject_id=$1 AND jsonb_exists(result,'email')""", subject)
    await tx.execute("""DELETE FROM outbox WHERE envelope->>'type'='identity.contact-challenge.v1'
        AND envelope->>'source'='identity' AND envelope->>'subject'=$1""", str(subject))
