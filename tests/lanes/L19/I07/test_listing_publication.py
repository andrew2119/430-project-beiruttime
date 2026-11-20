"""Private listing publication keeps each approved review generation current."""
import base64
import io
from datetime import datetime, timedelta, timezone
from hashlib import sha256
from uuid import uuid4

import jwt
import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from httpx import ASGITransport, AsyncClient
from PIL import Image

from bt_runtime.app.db import unit_of_work
from bt_runtime.app.settings import Settings
from service_app.main import create_app

pytest_plugins = ['bt_runtime.testing']


@pytest.mark.asyncio
async def test_two_private_listings_remain_eligible_after_independent_review(database_url):
    seller, reviewer, application = uuid4(), uuid4(), uuid4()
    sessions = {actor: uuid4() for actor in (seller, reviewer)}
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    public = key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    settings = Settings(database_url=database_url, service_name='identity',
                        auth_public_key=public, service_auth_public_key=public)
    app = create_app(settings)
    now = datetime.now(timezone.utc)
    expiry = now + timedelta(minutes=5)

    def headers(operation, actor=None):
        claims = dict(iss=settings.auth_issuer, iat=now, exp=expiry)
        if actor is None:
            claims.update(sub='catalog', type='service', aud='identity')
        else:
            claims.update(sub=str(actor), sid=str(sessions[actor]), type='access', aud=settings.auth_audience)
        return {'Authorization': 'Bearer ' + jwt.encode(claims, key, algorithm='RS256'),
                'Idempotency-Key': operation}

    image = io.BytesIO()
    Image.new('RGB', (32, 32), color=(128, 128, 128)).save(image, format='PNG')
    photo = base64.b64encode(image.getvalue()).decode()

    async with app.router.lifespan_context(app):
        async with unit_of_work(app.state.pool) as tx:
            for actor, session in sessions.items():
                await tx.execute("""INSERT INTO identity_accounts(id,email,display_name,password_hash)
                    VALUES($1,$2,'Test person','test-password-hash')""", actor, f'test-{actor}@example.invalid')
                await tx.execute('INSERT INTO identity_sessions(id,subject_id,expires_at) VALUES($1,$2,$3)',
                                 session, actor, expiry)
            await tx.execute("""INSERT INTO identity_private_applications
                (id,subject_id,revision,status,identity_name,contact,payout_reference)
                VALUES($1,$2,1,'approved','Test seller','test-contact','DEMO-test-payout')""", application, seller)
            await tx.execute("""INSERT INTO l02_private_reviews
                (id,application_id,applicant_id,reviewer_id,application_revision,state)
                VALUES(gen_random_uuid(),$1,$2,$3,1,'approved')""", application, seller, reviewer)
            await tx.execute("""INSERT INTO identity_access_grants(id,subject_id,role,permissions) VALUES
                (gen_random_uuid(),$1,'private_seller',ARRAY['identity.listings.publish']),
                (gen_random_uuid(),$2,'operator',ARRAY['identity.private-seller.assign','identity.private-seller.review'])""",
                seller, reviewer)

        async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test') as client:
            async def post(path, body, operation, actor=None):
                response = await client.post(path, json=body, headers=headers(operation, actor))
                assert response.status_code == 200, response.text
                return response.json()

            for number in (1, 2):
                listing, watch = str(uuid4()), str(uuid4())
                prefix = f'test-listing-{number}'
                path = f'/v1/listing-reviews/{listing}'
                validate = '/internal/v1/listing-eligibility/validate'
                operation = prefix + '-unreviewed'
                binding = dict(schema_version='listing-eligibility.v1', operation_id=operation,
                               subject_id=listing, listing_id=listing, watch_id=watch, actor_id=str(seller),
                               organization_id=None, expected_revision=2,
                               identity_digest=sha256(prefix.encode()).hexdigest())
                assert (await post(validate, binding, operation))['state'] == 'pending'
                issued = await post(path + '/challenges', {'revision': 0}, prefix + '-challenge', seller)
                submitted = await post(path + '/submissions', dict(
                    revision=issued['revision'], challenge_id=issued['challenge_id'], code=issued['code'],
                    photo_base64=photo), prefix + '-submission', seller)
                assigned = await post(path + '/assignment', dict(
                    revision=submitted['revision'], reviewer_id=str(reviewer)), prefix + '-assignment', reviewer)
                approved = await post(path + '/decision', dict(
                    revision=assigned['revision'], assignment_revision=assigned['assignment_revision'],
                    verdict='approved', reason='Test private photo and code inspected'), prefix + '-verdict', reviewer)
                assert approved['state'] == 'approved'

                operation = prefix + '-reviewed'
                binding['operation_id'] = operation
                for _ in range(3):
                    result = await post(validate, binding, operation)
                    assert (result['state'], result['current'], result['duplicate_review']) == ('eligible', True, 'clear')
                    assert result['proof_revision'] == approved['revision']
                    assert result['proof_listing_id'] == listing and result['proof_watch_id'] == watch
