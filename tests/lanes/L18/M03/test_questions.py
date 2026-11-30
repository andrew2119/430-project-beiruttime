import importlib.util
import json
from pathlib import Path

import asyncpg
import pytest
import pytest_asyncio

pytest_plugins = ['bt_runtime.testing']

root = Path(__file__).resolve().parents[4] / 'services/communications/modules/listing-questions'
spec = importlib.util.spec_from_file_location('questions', root / 'model.py')
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


async def authority(actor, organization, listing):
    return dict(allowed=actor != 'revoked' and organization is None and listing == 'listing',
                watch_id='watch', revision=3, seller_id='seller', can_answer=True, can_ask=True, can_report=True,
                assigned_moderator=actor in ('moderator', 'buyer'), assigned_question_ids=['q'])


async def assessment(text, kind):
    return 'abusive' not in text and 'private proof' not in text


@pytest_asyncio.fixture
async def store(database_url, database_owner_url):
    owner = await asyncpg.connect(database_owner_url)
    try:
        # The service's own migration run creates these tables; any other test database gets them here.
        if await owner.fetchval("SELECT to_regclass('l18_questions')") is None:
            await owner.execute((root / 'migrations/L18_0001_listing_questions.sql').read_text())
    finally:
        await owner.close()
    pool = await asyncpg.create_pool(database_url, min_size=1, max_size=4)
    try:
        yield m.Questions(pool, authority, assessment)
    finally:
        await pool.close()


async def count(store, table):
    return await store.pool.fetchval(f'SELECT count(*) FROM {table}')


async def outbox(store):
    return [row['payload'] for row in await store.pool.fetch('SELECT payload::text FROM l18_question_outbox ORDER BY operation')]


def body(kind='ask', **changes):
    return dict(operation_id='op', kind=kind, watch_id='watch', source_revision=3,
                expected_revision=0, question_id='q', text=' Is it original? ', **{}) | changes


async def command(store, actor='buyer', **changes):
    return await store.command(actor, None, 'listing', body(**changes))


@pytest.mark.asyncio
async def test_seller_only_and_matching_is_suggestion(store):
    await command(store)
    with pytest.raises(m.Rejected, match='denied'):
        await command(store, operation_id='answer', kind='answer', expected_revision=1)
    await command(store, 'seller', operation_id='answer', kind='answer', expected_revision=1, text='Yes')
    assert (await store.listing('buyer', None, 'listing', match='is IT original?'))['total'] == 1
    await command(store, operation_id='second', question_id='q2')
    assert (await store.listing('buyer', None, 'listing'))['total'] == 2


@pytest.mark.asyncio
@pytest.mark.parametrize('text', ['Email me at a@b.test', '+961 70 123 456', 'passport photo', 'رقم هاتف'])
async def test_sensitive_never_public(store, text):
    assert (await command(store, text=text))['state'] == 'held'
    assert (await store.listing('buyer', None, 'listing'))['items'] == []
    assert text not in (await outbox(store))[0]


@pytest.mark.asyncio
async def test_restart_duplicate_conflict_and_revocation(store):
    first = await command(store)
    restarted = m.Questions(store.pool, store.authority)
    assert await command(restarted) == first
    assert await restarted.lookup('buyer', None, 'listing', 'op') == first
    with pytest.raises(m.Rejected, match='conflict'):
        await command(store, text='Changed')
    with pytest.raises(m.Rejected, match='denied'):
        await command(store, 'revoked')
    with pytest.raises(m.Rejected, match='denied'):
        await store.lookup('seller', None, 'listing', 'op')


@pytest.mark.asyncio
async def test_stale_report_independence_and_audit(store):
    with pytest.raises(m.Rejected, match='stale'):
        await command(store, source_revision=2)
    await command(store)
    await command(store, kind='report', operation_id='report', expected_revision=1, text='Abusive')
    assert (await store.listing('buyer', None, 'listing'))['total'] == 0
    with pytest.raises(m.Rejected, match='denied'):
        await command(store, kind='hide', operation_id='hide', expected_revision=2, text='Abusive')
    await command(store, 'moderator', kind='hide', operation_id='hide', expected_revision=2, text='Abusive')
    assert await count(store, 'l18_question_audit') == 1
    with pytest.raises(m.Rejected, match='denied'):
        await command(store, kind='report', operation_id='report-again', expected_revision=3, text='Again')
    async with store.pool.acquire() as conn:
        assert await conn.fetchval("SELECT state FROM l18_questions") == 'hidden'
    assert await count(store, 'l18_question_reports') == 1


@pytest.mark.asyncio
@pytest.mark.parametrize('length,valid', [(0, False), (1, True), (2000, True), (2001, False)])
async def test_text_boundaries(store, length, valid):
    if valid:
        await command(store, text='x'*length)
    else:
        with pytest.raises(m.Rejected, match='invalid'):
            await command(store, text='x'*length)


@pytest.mark.asyncio
async def test_long_arabic_and_emoji_text_is_stored(store):
    # 2000 characters of Arabic and emoji is far past a btree entry; nothing indexes the full text.
    text = ('ساعة 😀 ' * 400)[:2000]
    assert (await command(store, text=text))['state'] == 'published'
    assert (await store.listing('buyer', None, 'listing'))['items'][0]['question'] == text.strip()


@pytest.mark.asyncio
async def test_timeout_fails_closed(store):
    async def unavailable(*args):
        raise TimeoutError
    store.authority = unavailable
    with pytest.raises(m.Rejected, match='unavailable'):
        await command(store)
    assert await count(store, 'l18_question_receipts') == 0


@pytest.mark.asyncio
async def test_thousand_rows_real_pagination(store):
    for i in range(1000):
        await command(store, question_id=f'q{i:04}', operation_id=f'op{i}')
    pages = [await store.listing('buyer', None, 'listing', page=i) for i in range(50)]
    assert all(p['total'] == 1000 and len(p['items']) == 20 for p in pages)
    assert len({r['id'] for p in pages for r in p['items']}) == 1000


@pytest.mark.asyncio
async def test_exact_content_assessment_and_default_hold(store):
    assert (await command(store, text='abusive language'))['state'] == 'held'
    assert (await command(store, operation_id='proof', question_id='proof', text='private proof enclosed'))['state'] == 'held'
    store.assessment = None
    assert (await command(store, operation_id='missing', question_id='missing'))['state'] == 'held'
    assert (await store.listing('buyer', None, 'listing'))['total'] == 0


@pytest.mark.asyncio
async def test_padding_cannot_bypass_bounds(store):
    with pytest.raises(m.Rejected, match='invalid'):
        await command(store, text=' ' * 2000 + 'x')


@pytest.mark.asyncio
async def test_watch_rebinding_and_exact_assignment(store):
    await command(store)
    original = store.authority
    async def changed(*args):
        scope = await original(*args)
        scope['watch_id'] = 'other'
        return scope
    store.authority = changed
    assert (await store.listing('buyer', None, 'listing'))['total'] == 0
    with pytest.raises(m.Rejected, match='stale'):
        await command(store, 'seller', kind='answer', operation_id='answer', expected_revision=1, watch_id='other')
    store.authority = original
    with pytest.raises(m.Rejected, match='denied'):
        await command(store, 'moderator', kind='hide', operation_id='hide', question_id='unassigned', expected_revision=1)


@pytest.mark.asyncio
async def test_private_appeal_and_independent_review(store):
    held = await command(store, text='private proof enclosed')
    appealed = await command(store, kind='appeal', operation_id='appeal', expected_revision=held['revision'], text='Please review the correction')
    assert appealed['revision'] == 2
    review = await store.review('moderator', None, 'listing', 'q')
    assert review['appeals'][0]['reason'] == 'Please review the correction'
    with pytest.raises(m.Rejected, match='denied'):
        await store.review('buyer', None, 'listing', 'q')
    with pytest.raises(m.Rejected, match='denied'):
        await store.review('moderator', None, 'listing', 'unassigned')
    assert (await store.listing('buyer', None, 'listing'))['total'] == 0
    assert 'proof' not in (await outbox(store))[0]


@pytest.mark.asyncio
async def test_an_author_can_still_appeal_after_a_moderator_hid_the_question(store):
    held = await command(store, text='private proof enclosed')
    hidden = await command(store, actor='moderator', kind='hide', operation_id='hide', expected_revision=held['revision'], text='Private reason')
    for operation, revision in (('future', hidden['revision'] + 1), ('none', 0)):
        with pytest.raises(m.Rejected, match='stale'):
            await command(store, kind='appeal', operation_id=operation, expected_revision=revision, text='Please review')
    appealed = await command(store, kind='appeal', operation_id='appeal', expected_revision=held['revision'], text='Please review')
    assert (appealed['state'], appealed['revision'], appealed['appealable']) == ('hidden', hidden['revision'] + 1, True)
    assert await count(store, 'l18_question_appeals') == 1


@pytest.mark.asyncio
async def test_no_receipt_offers_an_appeal_the_account_may_not_send(store):
    async def asking_only(actor, organization, listing):
        return await authority(actor, organization, listing) | {'can_report': False}
    limited = m.Questions(store.pool, asking_only, assessment)
    held = await command(limited, text='private proof enclosed')
    assert (held['state'] != 'published', held['appealable']) == (True, False)
    hidden = await command(limited, actor='moderator', kind='hide', operation_id='hide', expected_revision=held['revision'], text='Private reason')
    assert hidden['appealable'] is False
    with pytest.raises(m.Rejected, match='denied'):
        await command(limited, kind='appeal', operation_id='appeal', expected_revision=hidden['revision'], text='Please review')


@pytest.mark.asyncio
async def test_an_answer_that_would_be_held_is_refused_and_stores_nothing(store):
    await command(store)
    for operation, text in (('answer', 'Contact a@b.test'), ('abusive', 'abusive language')):
        with pytest.raises(m.Rejected, match='answer_refused'):
            await command(store, 'seller', kind='answer', operation_id=operation, expected_revision=1, text=text)
    store.assessment = None
    with pytest.raises(m.Rejected, match='answer_refused'):
        await command(store, 'seller', kind='answer', operation_id='missing', expected_revision=1, text='Yes')
    async def slow(text, kind):
        raise TimeoutError
    store.assessment = slow
    with pytest.raises(m.Rejected, match='unavailable'):
        await command(store, 'seller', kind='answer', operation_id='slow', expected_revision=1, text='Yes')
    assert (await count(store, 'l18_question_receipts'), await count(store, 'l18_question_outbox')) == (1, 1)
    items = (await store.listing('buyer', None, 'listing'))['items']
    assert [(row['id'], row['answer'], row['revision']) for row in items] == [('q', None, 1)]


@pytest.mark.asyncio
async def test_cross_organization_denies_and_rollback_is_atomic(store):
    with pytest.raises(m.Rejected, match='denied'):
        await store.command('buyer', 'other', 'listing', body())
    await command(store)
    with pytest.raises(m.Rejected, match='stale'):
        await command(store, operation_id='stale', kind='report', expected_revision=0)
    assert await count(store, 'l18_question_receipts') == 1
    assert await count(store, 'l18_question_outbox') == 1


@pytest.mark.asyncio
async def test_normalization_mixed_text_and_emoji(store):
    await command(store, text='  الساعة ＡＢＣ 😀  ')
    await command(store, 'seller', kind='answer', operation_id='answer', expected_revision=1, text='متوفرة Yes 😀')
    assert (await store.listing('buyer', None, 'listing', match='الساعة abc 😀'))['total'] == 1


@pytest.mark.asyncio
async def test_published_success_fixture_is_contract_identical(store):
    fixture_path = Path(__file__).resolve().parents[4] / 'packages/contracts-comms/listing-questions/fixtures.json'
    fixtures = json.loads(fixture_path.read_text())
    async def sample(actor, organization, listing):
        return dict(allowed=True, watch_id='sample-watch', revision=3, seller_id='sample-seller', can_ask=True)
    store.authority = sample
    result = await store.command('sample-buyer', None, 'sample-listing', fixtures['command'])
    assert result == fixtures['success']
    assert await store.lookup('sample-buyer', None, 'sample-listing', 'sample-operation') == fixtures['success']


@pytest.mark.asyncio
@pytest.mark.parametrize('scope', [None, {}, {'allowed': 'yes'}, {'allowed': True}, {'allowed': True, 'watch_id': 'watch', 'seller_id': 'seller', 'revision': True}])
async def test_missing_current_facts_fail_closed(store, scope):
    async def missing(*args):
        return scope
    store.authority = missing
    with pytest.raises(m.Rejected, match='unavailable'):
        await command(store)


@pytest.mark.asyncio
@pytest.mark.parametrize('change', [{'can_answer': 'false'}, {'can_ask': 1}, {'can_report': []}, {'assigned_moderator': 'false'}, {'assigned_question_ids': 'question'}, {'assigned_question_ids': [1]}, {'assigned_question_ids': ['q']*1001}])
async def test_malformed_permissions_fail_closed(store, change):
    original = store.authority
    async def malformed(*args):
        return await original(*args) | change
    store.authority = malformed
    with pytest.raises(m.Rejected, match='unavailable'):
        await command(store)


@pytest.mark.asyncio
async def test_revoked_moderator_cannot_read_retained_assignment(store):
    await command(store)
    original = store.authority
    async def revoked(*args):
        return await original(*args) | {'assigned_moderator': False}
    store.authority = revoked
    with pytest.raises(m.Rejected, match='denied'):
        await store.review('moderator', None, 'listing', 'q')


@pytest.mark.asyncio
async def test_question_reference_collision_is_stable_conflict(store):
    await command(store)
    await store.pool.execute("UPDATE l18_questions SET listing='another-listing' WHERE id='q'")
    with pytest.raises(m.Rejected, match='conflict'):
        await command(store, operation_id='collision')
    assert await count(store, 'l18_question_receipts') == 1
    assert await count(store, 'l18_question_outbox') == 1


@pytest.mark.asyncio
async def test_a_moderator_is_given_the_held_questions_nobody_else_is_shown(store):
    await command(store, text='private proof')
    moderator = await store.listing('moderator', None, 'listing')
    assert (moderator['items'], moderator['unlisted']) == ([], [{'id': 'q', 'question': 'private proof'}])
    for other in (None, 'seller'):
        seen = await store.listing(other, None, 'listing')
        assert (seen['items'], seen['unlisted']) == ([], [])
    suggested = await store.listing('moderator', None, 'listing', match='private proof')
    assert suggested['unlisted'] == []
    # The asker is also assigned to this question here, and may not review their own.
    own = await store.listing('buyer', None, 'listing')
    assert (own['assigned_question_ids'], own['unlisted']) == ([], [])


@pytest.mark.asyncio
async def test_a_long_held_question_is_listed_as_an_excerpt_of_two_hundred_characters(store):
    await command(store, text='private proof ' + 'x' * 400)
    listed = (await store.listing('moderator', None, 'listing'))['unlisted'][0]['question']
    assert (len(listed), listed[:13], listed[-1]) == (200, 'private proof', '…')


@pytest.mark.asyncio
async def test_a_check_of_earlier_answers_names_the_same_reviewable_questions_for_a_listing_moderator(store):
    await command(store)
    original = store.authority
    async def listing_wide(*args):
        return await original(*args) | {'moderates_listing': True, 'assigned_question_ids': []}
    store.authority = listing_wide
    listed = await store.listing('moderator', None, 'listing')
    suggested = await store.listing('moderator', None, 'listing', match='no earlier question')
    assert suggested['assigned_question_ids'] == listed['assigned_question_ids'] == ['q']
    assert (suggested['can_moderate'], suggested['unlisted']) == (True, [])


@pytest.mark.asyncio
async def test_current_assignments_change_without_losing_moderation(store):
    await command(store)
    await command(store, operation_id='second', question_id='another')
    before = await store.listing('moderator', None, 'listing')
    assert before['assigned_question_ids'] == ['q']
    original = store.authority
    async def reassigned(*args):
        # One assignment names no question, and one a question that now sits on another listing.
        return await original(*args) | {'assigned_question_ids': ['another', 'gone', 'q']}
    await store.pool.execute("UPDATE l18_questions SET listing='another-listing' WHERE id='q'")
    store.authority = reassigned
    after = await store.listing('moderator', None, 'listing')
    assert after['can_moderate'] is True
    assert after['assigned_question_ids'] == ['another']
    checked = await store.listing('moderator', None, 'listing', match='no earlier question')
    assert checked['assigned_question_ids'] == ['another']
    assert (await store.listing(None, None, 'listing'))['assigned_question_ids'] == []
