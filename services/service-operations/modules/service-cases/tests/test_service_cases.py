"""A care business's diagnosis of a customer's saved request, on an isolated Service Operations database."""
import time
from pathlib import Path
from uuid import uuid4

import asyncpg
import httpx
import jwt
import pytest
from bt_bulkheads import DependencyClient
from bt_runtime.app import db
from bt_runtime.app.main import create_app
from bt_runtime.app.settings import Settings
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa

MODULE = Path(__file__).resolve().parents[1]
STEP = 'L19.service-cases/L19_0003_service_case_diagnoses.sql'
LINES = [{'label': 'Movement service', 'kind': 'labor', 'mandatory': True},
         {'label': 'New crown seal', 'kind': 'part', 'mandatory': False}]


def key_pair():
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private = key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                serialization.NoEncryption()).decode()
    public = key.public_key().public_bytes(serialization.Encoding.PEM,
                                           serialization.PublicFormat.SubjectPublicKeyInfo).decode()
    return private, public


def service_token(private, sender='pricing', audience='service-operations'):
    now = int(time.time())
    return jwt.encode({'sub': sender, 'type': 'service', 'iss': 'beirut-time-identity', 'aud': audience,
                       'iat': now, 'exp': now + 60}, private, algorithm='RS256')


@pytest.mark.asyncio
async def test_business_diagnosis_is_saved_held_and_read_by_pricing_only(database_access):
    private, public = key_pair()
    settings = Settings(database_url=database_access.runtime_url, service_name='service-operations',
                        service_auth_public_key=public)
    app = create_app(settings)
    app.state.pool = pool = await db.create_pool(database_access.runtime_url)
    owner = await asyncpg.connect(database_access.owner_url)
    business, other, buyer, staff, case = (uuid4() for _ in range(5))
    grants = {'permissions': ['business.jobs.write', 'business.records.read'], 'actor': staff}

    def identity(request):
        organization = request.url.params['organization_id']
        return httpx.Response(200, json={
            'actor': {'subject_id': str(grants['actor']), 'session_id': 'proof', 'organization_id': organization},
            'roles': ['dealer'], 'permissions': [], 'organizations': [organization],
            'organization_grants': [{'organization_id': organization, 'roles': ['dealer'],
                                     'permissions': grants['permissions']}],
        })

    app.state.l19_case_clients = {'identity': DependencyClient(
        'identity', 'http://identity', transport=httpx.MockTransport(identity))}
    client = httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url='http://service-operations')

    async def listed(organization=business):
        return await client.get('/v1/service-cases', params={'organization_id': str(organization)},
                                headers={'Authorization': 'Bearer member'})

    async def save(expected, diagnosis='The seals are worn.', lines=LINES, organization=business, subject=case, seen=1):
        return await client.put(f'/v1/service-cases/{subject}/diagnosis',
                                params={'organization_id': str(organization)},
                                headers={'Authorization': 'Bearer member'},
                                json={'expected_revision': expected, 'case_revision': seen, 'diagnosis': diagnosis,
                                      'lines': lines})

    async def peer(method, path, body=None, token=None):
        return await client.request(method, f'/internal/v1/service-cases/{case}/{path}', json=body,
                                    headers={'Authorization': 'Bearer ' + (token or service_token(private))})

    try:
        for organization in (business, other):
            await owner.execute(
                """INSERT INTO directory_profiles(organization_id,revision,capabilities,contact,visit_en,visit_ar,
                scope_en,scope_ar,published) VALUES($1,1,ARRAY['maintenance'],'Counter','Visit','Visit','Care','Care',
                true)""", organization)
        await owner.execute(
            """INSERT INTO directory_choices(actor_id,id,organization_id,capability,purpose,revision,profile_revision)
            VALUES($1,$2,$3,'maintenance','servicing',1,1)""", buyer, case, business)

        assert (await listed()).json() == {'items': []}
        assert (await peer('GET', 'diagnosis')).status_code == 404

        # Only a member who may write, only for the chosen business, and never the customer.
        assert (await save(0, organization=other)).status_code == 404
        assert (await save(0, subject=uuid4())).status_code == 404
        grants['permissions'] = ['business.records.read']
        assert (await save(0)).status_code == 403
        assert (await listed()).status_code == 200
        grants['permissions'] = ['business.jobs.write', 'business.records.read']
        grants['actor'] = buyer
        assert (await save(0)).status_code == 403
        grants['actor'] = staff
        optional = [{**line, 'mandatory': False} for line in LINES]
        refused = await save(0, lines=optional)
        assert refused.status_code == 422 and refused.json()['error']['code'] == 'required_line'
        assert await owner.fetchval('SELECT count(*) FROM service_case_diagnoses') == 0

        first = await save(0)
        assert first.status_code == 200, first.text
        saved = first.json()
        assert (saved['case_id'], saved['case_revision'], saved['revision']) == (str(case), 1, 1)
        assert 'buyer_id' not in saved and str(buyer) not in (await listed()).text
        assert (await listed()).json()['items'] == [saved | {'current': True}]
        # A page asks for its own requests, however many others have a diagnosis.
        for wanted, found in ((case, [saved | {'current': True}]), (uuid4(), [])):
            page = await client.get('/v1/service-cases', headers={'Authorization': 'Bearer member'},
                                    params={'organization_id': str(business), 'case_id': str(wanted)})
            assert page.json() == {'items': found}
        # The same entry again answers the same; a different entry from an old page is refused.
        assert (await save(0)).json() == saved
        assert (await save(0, diagnosis='Something else.')).status_code == 409
        # Saved again unchanged from a current page, it stays the same diagnosis and never reads as new work.
        assert (await save(1)).json() == saved

        # Pricing alone reads it, under its own identity.
        assert (await client.get(f'/internal/v1/service-cases/{case}/diagnosis')).status_code == 401
        assert (await peer('GET', 'diagnosis', token='member')).status_code == 401
        assert (await peer('GET', 'diagnosis', token=service_token(private, 'orders'))).status_code == 403
        assert (await peer('GET', 'diagnosis', token=service_token(private, audience='pricing'))).status_code == 401
        source = (await peer('GET', 'diagnosis')).json()
        assert source == {
            'case_id': str(case), 'case_revision': 1, 'diagnosis_allowed': True, 'status': 'diagnosed',
            'id': saved['assessment_id'], 'revision': 1, 'current': True, 'lines': saved['lines'],
            'line_ids': [line['id'] for line in saved['lines']], 'buyer_id': str(buyer),
            'organization_id': str(business), 'currency': 'USD', 'diagnosis': 'The seals are worn.'}

        hold = {'operation': 'accept-first', 'assessment_id': saved['assessment_id'], 'revision': 1}
        assert (await peer('POST', 'hold', {**hold, 'revision': 2})).status_code == 409
        assert (await peer('POST', 'hold', hold)).status_code == 200
        assert (await peer('POST', 'hold', hold)).status_code == 200
        assert (await peer('POST', 'hold', {**hold, 'operation': 'accept-other'})).status_code == 409
        blocked = await save(1, diagnosis='The seals and the crown are worn.')
        assert blocked.status_code == 409 and blocked.json()['error']['code'] == 'diagnosis_held'
        assert (await peer('POST', 'release', {'operation': 'accept-other'})).json() == {'released': False}
        assert (await peer('POST', 'release', {'operation': 'accept-first'})).json() == {'released': True}

        second = (await save(1, diagnosis='The seals and the crown are worn.')).json()
        assert second['revision'] == 2 and second['assessment_id'] == saved['assessment_id']
        assert second['lines'] == saved['lines']
        assert (await peer('POST', 'hold', hold)).status_code == 409

        # A hold ends by itself.
        latest = {**hold, 'revision': 2}
        assert (await peer('POST', 'hold', latest)).status_code == 200
        await owner.execute("UPDATE service_case_diagnoses SET held_until=clock_timestamp()-interval '1 second'")
        assert (await peer('POST', 'hold', {**latest, 'operation': 'accept-later'})).status_code == 200

        # Once the customer saves the request again, the earlier diagnosis no longer stands.
        await owner.execute('UPDATE directory_choices SET revision=2 WHERE id=$1', case)
        assert [(item['revision'], item['current']) for item in (await listed()).json()['items']] == [(2, False)]
        stale = (await peer('GET', 'diagnosis')).json()
        assert (stale['current'], stale['diagnosis_allowed']) == (False, False)
        assert (await peer('POST', 'hold', {**latest, 'operation': 'accept-later'})).status_code == 409
        assert (await peer('POST', 'release', {'operation': 'accept-later'})).json() == {'released': True}
        # Writing from the request as it was before is refused.
        assert (await save(2, diagnosis='Checked again.')).status_code == 409
        third = (await save(2, diagnosis='Checked again.', seen=2)).json()
        assert (third['case_revision'], third['revision']) == (2, 3)
        assert (await peer('GET', 'diagnosis')).json()['current'] is True
        assert (await save(3, diagnosis='Checked again.', seen=2)).json() == third
        assert third['lines'] == saved['lines']

        # A business the customer moves to starts its own diagnosis, and the first one no longer sees any.
        await owner.execute('UPDATE directory_choices SET organization_id=$2,revision=3 WHERE id=$1', case, other)
        assert (await listed()).json() == {'items': []} and (await listed(other)).json() == {'items': []}
        moved = (await save(0, diagnosis='A second shop looked.', organization=other, seen=3)).json()
        assert moved['revision'] == 1 and moved['assessment_id'] != third['assessment_id']
        assert (await listed(other)).json()['items'] == [moved | {'current': True}]
        assert (await listed()).json() == {'items': []}
        assert (await peer('GET', 'diagnosis')).json()['id'] == moved['assessment_id']

        # The first business's record was never overwritten: it is there, outdated, if the customer comes back.
        assert await owner.fetchval('SELECT count(*) FROM service_case_diagnoses') == 2
        await owner.execute('UPDATE directory_choices SET organization_id=$2,revision=4 WHERE id=$1', case, business)
        assert (await listed()).json()['items'] == [third | {'current': False}]
        returned = (await peer('GET', 'diagnosis')).json()
        assert (returned['id'], returned['revision'], returned['current']) == (third['assessment_id'], 3, False)
        # Holding one business's diagnosis holds only that one.
        changed = [{**LINES[0], 'label': LINES[0]['label'] + ' again'}, *LINES[1:]]
        renewed = (await save(3, diagnosis='Checked again.', seen=4, lines=changed)).json()
        assert (renewed['case_revision'], renewed['revision']) == (4, 4)
        # A different list is different work, with its own references.
        assert not {line['id'] for line in renewed['lines']} & {line['id'] for line in third['lines']}
        assert (await peer('POST', 'hold', {**hold, 'revision': 4, 'operation': 'accept-back'})).status_code == 200
        assert await owner.fetchval(
            'SELECT count(*) FROM service_case_diagnoses WHERE held_operation IS NOT NULL') == 1
    finally:
        await client.aclose()
        for value in app.state.l19_case_clients.values():
            await value.aclose()
        await pool.close()
        await owner.close()


@pytest.mark.asyncio
async def test_downgrade_removes_only_this_table_and_its_ledger_row(database_owner_url):
    async def snapshot(connection):
        tables = {row[0] for row in await connection.fetch(
            "SELECT tablename FROM pg_tables WHERE schemaname='public'")}
        ledger = {row[0] for row in await connection.fetch('SELECT step_id FROM migration_ledger')}
        return tables, ledger

    owner = await asyncpg.connect(database_owner_url)
    try:
        tables, ledger = await snapshot(owner)
        assert 'service_case_diagnoses' in tables and STEP in ledger
        downgrade = (MODULE / 'downgrade/L19_0003_service_case_diagnoses.sql').read_text()
        for _ in range(2):
            await owner.execute(downgrade)
            assert await snapshot(owner) == (tables - {'service_case_diagnoses'}, ledger - {STEP})
        await db.migrate(database_owner_url, MODULE.parent)
        assert await snapshot(owner) == (tables, ledger)
    finally:
        await owner.close()
