"""Bounded native command contracts; no connected execution."""
import importlib.util
import json
from pathlib import Path
import stat
import tempfile
import unittest
from unittest.mock import Mock, patch
from urllib.parse import parse_qs

spec = importlib.util.spec_from_file_location(
    'connected_walkthrough', Path(__file__).with_name('connected_walkthrough.py'))
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class NativeWalkthroughTests(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        self.run = Path(self.folder.name)
        (self.run / 'domain-contracts/bt_contracts').mkdir(parents=True)
        self.config = self.run / 'native-v1.json'
        self.config.write_text(json.dumps({'schema_version': 1, 'services': {
            name: {'env': {'BT_DATABASE_URL': 'private-database',
                           'CATALOG_URL': 'catalog-provider', 'PRICING_URL': 'pricing-provider'}}
            for name in ('catalog', 'identity')}}))
        self.config.chmod(0o600)
        for target in ('socket.socket.connect', 'subprocess.Popen'):
            guard = patch(target, side_effect=AssertionError('Unexpected external operation'))
            guard.start()
            self.addCleanup(guard.stop)
        self.client = Mock()
        self.client.request.side_effect = AssertionError('Unexpected HTTP request')
        client_patch = patch.object(module.httpx, 'Client', return_value=self.client)
        client_patch.start()
        self.addCleanup(client_patch.stop)
        self.walk = module.Walkthrough('http://example.test', 'native', self.run)
        self.walk.state = {'accounts': {
            name: {'access_token': name + '-private-token'} for name in ('seller', 'dealer', 'brand')},
            'businesses': {'dealer': {'id': 'business-reference'}, 'brand': {'id': 'brand-reference'}}}

    def test_reviewed_stock_media_request_survives_gateway_and_refresh(self):
        for actor, listing_key in (('seller', 'DEMO-WATCH-01'),
                                   ('dealer', 'DEMO-WATCH-02'), ('brand', 'DEMO-WATCH-06')):
            with self.subTest(actor=actor):
                root = self.run / actor
                (root / 'demo').mkdir(parents=True)
                (root / 'web/public/demo/watches').mkdir(parents=True)
                asset = 'fixture asset&1'
                content = b'fixture-image-bytes'
                (root / 'web/public/demo/watches/fixture.jpg').write_bytes(content)
                (root / 'demo/images-manifest.json').write_text(json.dumps({'assets': [
                    {'id': asset, 'file': 'fixture.jpg'}]}))
                (root / 'demo/listings.json').write_text(json.dumps({'listings': [{
                    'id': listing_key, 'seller_type': 'private' if actor == 'seller' else 'dealer',
                    'brand': 'Fixture', 'model': 'Fixture', 'condition': 'Fixture condition',
                    'location': 'Beirut', 'sale_mode': 'fixed-price', 'price_minor': 100,
                    'image_ids': [asset]}]}))
                row = {'id': 'fixture-listing', 'status': 'draft', 'revision': 7, 'photo_ids': [], 'facts': {'price_minor': 100}}
                self.walk.state['accounts'][actor]['refresh_cookie'] = 'test-refresh-cookie'
                refreshed = {'access_token': 'test-refreshed-token'}
                self.client.cookies.get.return_value = 'test-refresh-cookie'
                self.client.request.side_effect = [
                    module.httpx.Response(401),
                    module.httpx.Response(201, json={'listing': {**row, 'revision': 8}})]
                original_call = self.walk.call
                def command(service, method, route, *args, **kwargs):
                    if service == 'pricing':
                        raise StopIteration
                    if route.endswith('/refresh'):
                        return refreshed
                    if '/media?' in route:
                        return original_call(service, method, route, *args, **kwargs)
                    return row
                with patch.object(module, 'ROOT', root), patch.object(self.walk, 'login'), \
                        patch.object(self.walk, 'call', side_effect=command):
                    with self.assertRaises(StopIteration):
                        self.walk.prepare_reviewed_stock()
                first, retry = self.client.request.call_args_list[-2:]
                self.assertEqual(first.args[:1], ('POST',))
                route, query = first.args[1].split('?')
                self.assertEqual(route, '/api/web/v1/catalog/v1/seller/listings/fixture-listing/media')
                expected = {'kind': ['public_photo'], 'public_safe': ['true'], 'demo_asset': [asset]}
                if actor != 'seller':
                    expected['organization_id'] = [self.walk.state['businesses'][actor]['id']]
                self.assertEqual(parse_qs(query), expected)
                self.assertEqual(first.kwargs['content'], content)
                self.assertIsNone(first.kwargs['json'])
                # These are the headers the gateway forwards to catalog.
                forwarded = {key: value for key, value in retry.kwargs['headers'].items()
                             if key in ('Authorization', 'Content-Type', 'Idempotency-Key', 'If-Match')}
                self.assertEqual(forwarded, retry.kwargs['headers'])
                self.assertEqual(forwarded['Content-Type'], 'application/octet-stream')
                self.assertEqual(forwarded['If-Match'], '7')
                self.assertTrue(forwarded['Idempotency-Key'])
                self.assertEqual(first.kwargs['headers']['Idempotency-Key'], forwarded['Idempotency-Key'])
                self.assertEqual(forwarded['Authorization'], 'Bearer test-refreshed-token')
                self.assertEqual(retry.args, first.args)
                self.assertEqual(retry.kwargs['content'], content)

    def test_publication_resume_after_committed_response_loss(self):
        fixtures = json.loads((module.ROOT / 'demo/listings.json').read_text())['listings']
        first_dealer, next_dealer, *_ = [item['id'] for item in fixtures
                                        if item['seller_type'] != 'private' and item['id'] != 'DEMO-WATCH-06']
        for lost_listing in (first_dealer, fixtures[-1]['id']):
            with self.subTest(lost_listing=lost_listing):
                folder = self.run / lost_listing
                walk = module.Walkthrough('http://example.test', 'native', folder)
                walk.state = json.loads(json.dumps(self.walk.state))
                walk.state['accounts']['operator'] = {
                    'account': {'id': 'test-reviewer'}, 'access_token': 'test-review-token'}
                for name in ('seller', 'dealer', 'brand'):
                    walk.state['accounts'][name]['account'] = {'id': 'test-' + name}
                rows, quotes, publications = {}, {}, []
                unavailable = {'error': {'code': 'unavailable'}}
                interrupt_read = False
                recovery_state = {}
                later_reads = 0

                def request(method, route, **kwargs):
                    nonlocal interrupt_read, later_reads
                    path, _, query = route.partition('?')
                    body = kwargs['json']
                    if '/pricing/' in path:
                        identifier = 'quote-' + body['subject_id']
                        self.assertNotIn(identifier, quotes)
                        quotes[identifier] = body
                        actor = next(name for name, session in walk.state['accounts'].items()
                                     if kwargs['headers']['Authorization'] == 'Bearer ' + session['access_token'])
                        return module.httpx.Response(201, json={
                            'id': identifier, 'schedule_id': 'usd-v2', 'owner_id': 'test-' + actor})
                    if '/identity/' in path:
                        return module.httpx.Response(201, json={
                            'revision': 1, 'challenge_id': 'test-challenge',
                            'code': 'test-verification-code', 'assignment_revision': 1})
                    if path.endswith('/discovery/watches'):
                        return module.httpx.Response(200, json={'items': [{'demo': True}]})
                    if path.endswith('/seller/listings'):
                        if method == 'GET':
                            owner = query or 'seller'
                            return module.httpx.Response(200, json={'items': [
                                row for row in rows.values() if row['owner'] == owner]})
                        identifier = body['demo_key']
                        self.assertNotIn(identifier, rows)
                        rows[identifier] = {
                            'id': identifier, 'revision': len(rows) + 1, 'is_demo': True,
                            'owner': query or 'seller', 'status': 'draft',
                            'photo_ids': ['test-photo'], 'facts': body['facts']}
                        return module.httpx.Response(201, json=rows[identifier])
                    identifier = path.split('/seller/listings/', 1)[1].split('/')[0]
                    row = rows[identifier]
                    if method == 'GET':
                        if interrupt_read:
                            interrupt_read = False
                            raise TimeoutError('Listing read interrupted')
                        if identifier == next_dealer and recovery_state:
                            later_reads += 1
                            if later_reads == 2:
                                return module.httpx.Response(200, json={**row, **recovery_state})
                        return module.httpx.Response(200, json=row)
                    quote = quotes[body['fee_quote_id']]
                    actual = (quote['subject_id'], quote['subject_revision'], quote['price_minor'])
                    required = (identifier, row['revision'], row['facts']['price_minor'])
                    if actual != required:
                        return module.httpx.Response(409, json={'error': {'code': 'fee_quote_mismatch'}})
                    if not query and not any(
                        call.args[1].endswith(f'/listing-reviews/{identifier}/decision')
                        for call in self.client.request.call_args_list
                    ):
                        return module.httpx.Response(503, json={'error': {'code': 'publication_review_pending'}})
                    self.assertEqual(row['status'], 'draft')
                    publications.append(identifier)
                    row.update(status='published', revision=row['revision'] + 1,
                               fee_snapshot={'id': body['fee_quote_id']}, rules_version=body['rules_version'])
                    if identifier == lost_listing:
                        interrupt_read = True
                        return module.httpx.Response(503, json=unavailable)
                    return module.httpx.Response(200, json=row)

                self.client.request.reset_mock()
                self.client.request.side_effect = request
                with patch.object(walk, 'login'):
                    with self.assertRaisesRegex(TimeoutError, 'Listing read interrupted'):
                        walk.run_phase('publication')
                journal = walk.state['call_journal']
                quote_key = next(key for key, entry in journal.items()
                                 if entry['route'] == '/v1/quotes' and
                                 entry['body']['subject_id'] == lost_listing)
                fields = json.loads(quote_key)
                self.assertEqual(fields[-1], f'publication-quote:{lost_listing}:{rows[lost_listing]["revision"] - 1}')
                committed = rows[lost_listing]
                for field, wrong in (
                    ('fee_snapshot', {'id': 'test-other-quote'}),
                    ('revision', committed['revision'] + 1),
                ):
                    with self.subTest(mismatched_field=field):
                        original = committed[field]
                        committed[field] = wrong
                        restarted = module.Walkthrough('http://example.test', 'native', folder)
                        self.client.request.reset_mock()
                        try:
                            with patch.object(restarted, 'login'):
                                with self.assertRaisesRegex(RuntimeError, 'published terms differ'):
                                    restarted.run_phase('publication')
                            self.assertTrue(self.client.request.call_args_list)
                            self.assertTrue(all(call.args[0] == 'GET'
                                                for call in self.client.request.call_args_list))
                            self.assertNotIn('publication', restarted.state.get('completed_phases', []))
                        finally:
                            committed[field] = original
                if lost_listing == first_dealer:
                    later = next_dealer
                    selection = '?' + rows[lost_listing]['owner']
                    rejected_route = f'/v1/seller/listings/{later}/publish' + selection
                    rejected_body = {'fee_quote_id': 'quote-' + lost_listing, 'rules_version': 'usd-v2'}
                    rejected_key = json.dumps(['publication', 'catalog', 'POST', rejected_route,
                                               'dealer', 'reviewed'])
                    original_call = walk.call

                    def use_legacy_quote(service, method, route, actor=None, body=None, **kwargs):
                        if service == 'pricing' and body['subject_id'] == later:
                            headers = {'If-Match': str(rows[later]['revision'])}
                            journal[rejected_key] = {
                                'service': 'catalog', 'method': 'POST', 'route': rejected_route,
                                'body': rejected_body, 'headers': headers, 'operation_id': 'test-rejected-key'}
                            walk.save()
                            original_call('catalog', 'POST', rejected_route, 'dealer', rejected_body,
                                          headers={**headers, 'Idempotency-Key': 'test-rejected-key'},
                                          durable=False)
                        return original_call(service, method, route, actor, body, **kwargs)

                    with patch.object(walk, 'login'), patch.object(walk, 'call', side_effect=use_legacy_quote):
                        with self.assertRaises(module.UnexpectedResponse) as denied:
                            walk.run_phase('publication')
                    self.assertEqual(denied.exception.status, 409)
                    self.assertEqual(rows[later]['status'], 'draft')

                # Restore the previous journal format for listing creation and quotes.
                positions = {}
                legacy_quotes = set()
                for key, entry in list(journal.items()):
                    if entry['route'].split('?')[0] not in ('/v1/seller/listings', '/v1/quotes'):
                        continue
                    fields = json.loads(key)
                    scope = (*fields[:3], entry['route'], fields[4])
                    position = positions.get(scope, 0)
                    positions[scope] = position + 1
                    del entry['binding']
                    if entry['route'] == '/v1/quotes':
                        legacy_quotes.add(entry['body']['subject_id'])
                    journal[json.dumps([*scope, position])] = journal.pop(key)
                walk.save()
                resumed = module.Walkthrough('http://example.test', 'native', folder)
                self.client.request.reset_mock()
                first_row = rows[fixtures[0]['id']]
                original_facts = first_row['facts']
                first_row['facts'] = {**original_facts, 'price_minor': original_facts['price_minor'] + 1}
                with patch.object(resumed, 'login'):
                    with self.assertRaisesRegex(RuntimeError, 'Cannot reconcile legacy listing creation'):
                        resumed.run_phase('publication')
                self.assertEqual([call.args[0] for call in self.client.request.call_args_list], ['GET'])
                first_row['facts'] = original_facts
                if lost_listing == first_dealer:
                    publication_route = '/api/web/v1/catalog' + rejected_route
                    for state in ({'status': 'publication_pending'}, {'revision': rows[later]['revision'] + 1}):
                        recovery_state = state
                        later_reads = 0
                        self.client.request.reset_mock()
                        with patch.object(resumed, 'login'):
                            with self.assertRaisesRegex(RuntimeError, 'publication is not an unchanged draft'):
                                resumed.run_phase('publication')
                        self.assertNotIn(('POST', publication_route),
                                         [call.args for call in self.client.request.call_args_list])
                    recovery_state = {}
                self.client.request.reset_mock()
                with patch.object(resumed, 'login'):
                    resumed.run_phase('publication')
                first_read = self.client.request.call_args_list[0]
                self.assertEqual(first_read.args, ('GET', '/api/web/v1/catalog/v1/seller/listings'))
                self.assertEqual(publications, [item['id'] for item in fixtures])
                self.assertEqual(len(quotes), len(fixtures))
                self.assertIn('publication', resumed.state['completed_phases'])
                for row in resumed.state['listings']:
                    quote = quotes['quote-' + row['id']]
                    self.assertEqual(quote['subject_revision'], row['revision'] - 1)
                    self.assertEqual(quote['price_minor'], row['facts']['price_minor'])
                    if row['id'] not in legacy_quotes:
                        operation = f'publication-quote:{row["id"]}:{quote["subject_revision"]}'
                        self.assertTrue(any(json.loads(key)[-1] == operation
                                            for key in resumed.state['call_journal']))

                if lost_listing == first_dealer:
                    self.assertIn('quote-' + later, quotes)
                    commands = self.client.request.call_args_list
                    corrected = next(index for index, call in enumerate(commands)
                                     if call.args == ('POST', '/api/web/v1/catalog' + rejected_route))
                    listing_route = '/api/web/v1/catalog' + rejected_route.replace('/publish?', '?')
                    self.assertEqual(commands[corrected - 1].args, ('GET', listing_route))
                    self.assertEqual(commands[corrected].kwargs['json']['fee_quote_id'], 'quote-' + later)
                    self.assertNotEqual(commands[corrected].kwargs['headers']['Idempotency-Key'],
                                        'test-rejected-key')
                    self.assertEqual(resumed.state['call_journal'][rejected_key]['body'], rejected_body)

                source = rows[lost_listing]
                quote = quotes['quote-' + lost_listing]
                other = {**source, 'id': 'test-other-listing', 'status': 'draft',
                         'revision': quote['subject_revision']}
                rows[other['id']] = other
                self.assertEqual(other['facts']['price_minor'], quote['price_minor'])
                selected = '?' + other['owner']
                actor = 'brand' if lost_listing == 'DEMO-WATCH-06' else 'dealer'
                with self.assertRaises(module.UnexpectedResponse) as denied:
                    resumed.publish_listing('/v1/seller/listings/' + other['id'], selected, actor,
                                            {'fee_quote_id': 'quote-' + lost_listing, 'rules_version': 'usd-v2'},
                                            {'If-Match': str(other['revision'])}, f'{other["id"]}:{other["revision"]}')
                self.assertEqual(denied.exception.status, 409)
                self.assertEqual(other['status'], 'draft')

    def test_legacy_listing_creation_retries_when_absent(self):
        self.walk.state['accounts']['dealer']['account'] = {'id': 'test-dealer'}
        selection = '?organization_id=business-reference'
        route = '/v1/seller/listings' + selection
        receipt_route = '/v1/seller/listings/test-listing' + selection
        facts = {'reference': 'test-watch', 'price_minor': 100}
        body = {'facts': facts, 'demo_key': facts['reference']}
        self.walk.phase = 'publication'
        legacy_key = json.dumps(['publication', 'catalog', 'POST', route, 'dealer', 0])
        self.walk.state['call_journal'] = {legacy_key: {
            'service': 'catalog', 'method': 'POST', 'route': route,
            'headers': {}, 'body': body, 'operation_id': 'test-original-create',
        }}
        self.walk.save()

        resumed = module.Walkthrough('http://example.test', 'native', self.run)
        resumed.phase = 'publication'
        for account_id, selected, candidate in (
            ('test-other-dealer', selection, facts),
            ('test-dealer', '?organization_id=test-other-business', facts),
            ('test-dealer', selection, {**facts, 'price_minor': 200}),
        ):
            with self.subTest(account_id=account_id, selected=selected, candidate=candidate):
                resumed.state['accounts']['dealer']['account'] = {'id': account_id}
                with self.assertRaisesRegex(RuntimeError, 'journal request mismatch'):
                    resumed.read_demo_listing(selected, 'dealer', candidate)
                self.client.request.assert_not_called()

        resumed.state['accounts']['dealer']['account'] = {'id': 'test-dealer'}
        resumed.state['accounts']['dealer']['access_token'] = 'test-renewed-token'
        row = {'id': 'test-listing', 'status': 'draft', 'facts': facts}
        self.client.request.side_effect = [
            module.httpx.Response(200, json={'items': [], 'next_cursor': 'test-next-page'}),
            module.httpx.Response(200, json={'items': [], 'next_cursor': None}),
            module.httpx.Response(201, json=row),
            module.httpx.Response(200, json=row),
        ]
        with self.assertRaisesRegex(RuntimeError, 'Cannot reconcile legacy listing creation'):
            resumed.read_demo_listing(selection, 'dealer', facts)
        self.assertEqual([call.args[0] for call in self.client.request.call_args_list], ['GET'])
        self.client.request.reset_mock()

        self.assertEqual(resumed.read_demo_listing(selection, 'dealer', facts), row)
        read, create, verify = self.client.request.call_args_list
        prefix = '/api/web/v1/catalog'
        self.assertEqual(read.args, ('GET', prefix + route))
        self.assertEqual(create.args, ('POST', prefix + route))
        self.assertEqual(create.kwargs['json'], body)
        self.assertEqual(create.kwargs['headers']['Idempotency-Key'], 'test-original-create')
        self.assertEqual(create.kwargs['headers']['Authorization'], 'Bearer test-renewed-token')
        self.assertEqual(verify.args, ('GET', prefix + receipt_route))
        semantic_key = resumed.journal_key('catalog', 'POST', route, 'dealer', 'listing:test-watch')
        journal = json.loads(resumed.path.read_text())['call_journal']
        self.assertEqual(list(journal), [semantic_key])
        self.assertEqual(journal[semantic_key]['operation_id'], 'test-original-create')
        self.assertEqual(journal[semantic_key]['response'], row)

    def test_publication_quote_rejects_in_place_subject_change(self):
        self.walk.state['accounts']['dealer']['account'] = {'id': 'test-dealer'}
        self.walk.phase = 'publication'
        body = {'subject_id': 'test-listing-a', 'subject_revision': 7, 'price_minor': 100}
        original = dict(body)
        scope = {'operation': 'publication-quote:test-listing-a:7', 'business': 'test-business'}
        quote = {'id': 'test-quote-a'}
        self.client.request.side_effect = [module.httpx.Response(201, json=quote)]
        self.assertEqual(self.walk.call('pricing', 'POST', '/v1/quotes', 'dealer', body, **scope), quote)
        self.client.request.reset_mock()

        body['subject_id'] = 'test-listing-b'
        with self.assertRaisesRegex(RuntimeError, 'journal request mismatch'):
            self.walk.call('pricing', 'POST', '/v1/quotes', 'dealer', body, **scope)
        self.assertEqual(self.walk.call('pricing', 'POST', '/v1/quotes', 'dealer', original, **scope), quote)
        self.client.request.assert_not_called()

    def test_publication_quote_rejects_changed_binding_or_economics(self):
        self.walk.state['accounts']['dealer']['account'] = {'id': 'test-dealer'}
        self.walk.phase = 'publication'
        body = {'subject_id': 'test-listing', 'subject_revision': 7, 'price_minor': 100}
        operation = 'publication-quote:test-listing:7'
        self.client.request.side_effect = [module.httpx.Response(201, json={'id': 'test-quote'})]
        self.walk.call('pricing', 'POST', '/v1/quotes', 'dealer', body,
                       operation=operation, business='test-business')

        resumed = module.Walkthrough('http://example.test', 'native', self.run)
        resumed.phase = 'publication'
        self.client.request.reset_mock()
        for candidate, business, account_id in (
            ({**body, 'price_minor': 200}, 'test-business', 'test-dealer'),
            (body, 'test-other-business', 'test-dealer'),
            (body, 'test-business', 'test-other-dealer'),
        ):
            with self.subTest(candidate=candidate, business=business, account_id=account_id):
                resumed.state['accounts']['dealer']['account']['id'] = account_id
                with self.assertRaisesRegex(RuntimeError, 'journal request mismatch'):
                    resumed.call('pricing', 'POST', '/v1/quotes', 'dealer', candidate,
                                 operation=operation, business=business)
        self.client.request.assert_not_called()

    def test_original_journal_resumes_uncommitted_publication_with_original_key(self):
        fixtures = json.loads((module.ROOT / 'demo/listings.json').read_text())
        for actor, interrupted in (('dealer', 'publication'), ('dealer', 'quote'),
                                   ('seller', 'publication'), ('seller', 'challenge'),
                                   ('seller', 'submission'), ('seller', 'wrong-quote')):
            with self.subTest(actor=actor, interrupted=interrupted):
                review_pending = interrupted in ('challenge', 'submission')
                wrong_quote = interrupted == 'wrong-quote'
                item = fixtures['listings'][0 if actor == 'seller' else 1]
                folder = self.run / f'{actor}-{interrupted}'
                walk = module.Walkthrough('http://example.test', 'native', folder)
                walk.state = json.loads(json.dumps(self.walk.state))
                account_id = 'test-' + actor
                walk.state['accounts'][actor]['account'] = {'id': account_id}
                walk.state['accounts']['operator'] = {
                    'account': {'id': 'test-reviewer'}, 'access_token': 'test-review-token'}
                walk.phase = 'publication'
                listing_id = item['id']
                selection = '' if actor == 'seller' else '?organization_id=business-reference'
                path = '/v1/seller/listings/' + listing_id
                quote_body = {'subject_id': listing_id, 'subject_revision': 7, 'purpose': 'purchase',
                              'source': 'sample', 'schedule_id': 'usd-v2', 'currency': 'USD',
                              'price_minor': item['price_minor']}
                quote = {**quote_body, 'id': 'test-quote', 'owner_id': account_id}
                publication = {'fee_quote_id': quote['id'], 'rules_version': quote['schedule_id']}
                journal = walk.state['call_journal'] = {}

                def record(service, route, name, operation, body, **receipt):
                    journal[walk.journal_key(service, 'POST', route, name, operation)] = {
                        'service': service, 'method': 'POST', 'route': route,
                        'body': body, 'headers': {}, 'operation_id': f'test-original-{operation}', **receipt}

                publish_route = path + '/publish' + selection
                old_publication = publication
                if wrong_quote:
                    other_terms = {**quote_body, 'subject_id': 'test-other-listing'}
                    record('pricing', '/v1/quotes', actor, 0, other_terms, status=201,
                           response={**quote, **other_terms, 'id': 'test-other-quote'})
                    old_publication = {**publication, 'fee_quote_id': 'test-other-quote'}
                else:
                    quote_receipt = {} if interrupted == 'quote' else {'status': 201, 'response': quote}
                    record('pricing', '/v1/quotes', actor, 0, quote_body, **quote_receipt)
                if interrupted in ('publication', 'wrong-quote'):
                    record('catalog', publish_route, actor, 'reviewed', old_publication,
                           headers={'If-Match': '7'})
                review_path = '/v1/listing-reviews/' + listing_id
                if actor == 'seller':
                    record('catalog', publish_route, actor, 'unreviewed', old_publication,
                           headers={'If-Match': '7'}, status=503,
                           response={'error': {'code': 'publication_review_pending'}})
                    if review_pending:
                        challenge_receipt = {} if interrupted == 'challenge' else {
                            'status': 200, 'response': {'revision': 1, 'challenge_id': 'test-challenge',
                                                        'code': 'test-verification-code'}}
                        record('identity', review_path + '/challenges', actor, 0, {'revision': 0},
                               **challenge_receipt)
                    else:
                        record('identity', review_path + '/challenges', actor, 0, {'revision': 0},
                               status=200, response={'revision': 1, 'challenge_id': 'test-challenge',
                                                     'code': 'test-verification-code'})
                        record('identity', review_path + '/submissions', actor, 0,
                               {'revision': 1, 'challenge_id': 'test-challenge', 'code': 'test-verification-code',
                                'photo_base64': 'test-photo'}, status=200, response={'revision': 2})
                        record('identity', review_path + '/assignment', 'operator', 0,
                               {'revision': 2, 'reviewer_id': 'test-reviewer'},
                               status=200, response={'revision': 3, 'assignment_revision': 1})
                        record('identity', review_path + '/decision', 'operator', 0,
                               {'revision': 3, 'assignment_revision': 1, 'verdict': 'approved',
                                'reason': 'Synthetic private watch photo and code inspected'},
                               status=200, response={'state': 'approved'})
                walk.save()
                row = {'id': listing_id, 'status': 'draft', 'revision': 7, 'photo_ids': ['test-photo'],
                       'facts': {'price_minor': item['price_minor'], 'currency': 'USD'}}
                unavailable = module.httpx.Response(503, json={'error': {'code': 'unavailable'}})
                posts = []
                review_actions = []
                quote_retries = []
                interrupt_read = False

                def request(method, route, **kwargs):
                    nonlocal interrupt_read
                    key = kwargs['headers']['Idempotency-Key']
                    if route == '/api/web/v1/pricing/v1/quotes':
                        self.assertIn(interrupted, ('quote', 'wrong-quote'))
                        self.assertEqual(kwargs['json'], quote_body)
                        if wrong_quote:
                            self.assertNotEqual(key, 'test-original-0')
                        else:
                            self.assertEqual(key, 'test-original-0')
                        quote_retries.append(key)
                        return module.httpx.Response(201, json=quote)
                    if route.startswith('/api/web/v1/identity' + review_path + '/'):
                        self.assertTrue(review_pending)
                        action = route.rsplit('/', 1)[-1]
                        review_actions.append(action)
                        if action == 'challenges':
                            self.assertEqual(kwargs['json'], {'revision': 0})
                            self.assertEqual(key, 'test-original-0')
                        if action == 'submissions':
                            self.assertEqual(kwargs['json']['challenge_id'], 'test-challenge')
                            self.assertEqual(kwargs['json']['revision'], 1)
                        return module.httpx.Response(200, json={
                            'revision': len(review_actions), 'challenge_id': 'test-challenge',
                            'code': 'test-verification-code', 'assignment_revision': 1, 'state': 'approved'})
                    self.assertEqual(route, '/api/web/v1/catalog' + (
                        path + selection if method == 'GET' else publish_route))
                    if method == 'GET':
                        if interrupt_read:
                            interrupt_read = False
                            raise TimeoutError('Listing read interrupted')
                        return module.httpx.Response(200, json=row)
                    self.assertEqual(kwargs['json'], publication)
                    self.assertEqual(kwargs['headers']['If-Match'], '7')
                    if interrupted == 'publication':
                        self.assertEqual(key, 'test-original-reviewed')
                    if wrong_quote:
                        self.assertNotIn(key, ('test-original-unreviewed', 'test-original-reviewed'))
                    posts.append(key)
                    if len(posts) == 1:
                        if wrong_quote:
                            row.update(status='publication_pending', fee_snapshot={'id': quote['id']},
                                       rules_version=publication['rules_version'])
                            interrupt_read = True
                        return unavailable
                    row.update(status='published', revision=8)
                    return module.httpx.Response(200, json=row)

                self.client.request.reset_mock()
                self.client.request.side_effect = request
                resumed = module.Walkthrough('http://example.test', 'native', folder)
                resumed.phase = 'publication'
                resumed.state['accounts'][actor]['access_token'] = 'test-renewed-token'
                bindings = () if wrong_quote else ((selection, 'test-other-account'),
                                                   ('?organization_id=test-other-business', account_id))
                for business, caller in bindings:
                    resumed.state['accounts'][actor]['account']['id'] = caller
                    with self.assertRaisesRegex(RuntimeError, 'journal request mismatch'):
                        resumed.call('pricing', 'POST', '/v1/quotes', actor, quote_body,
                                     operation=f'publication-quote:{listing_id}:7', business=business)
                    self.client.request.assert_not_called()
                resumed.state['accounts'][actor]['account']['id'] = account_id
                with patch.object(resumed, 'login'), patch.object(resumed, 'read_demo_listing', return_value=row.copy()), \
                        patch.object(module.base64, 'b64encode', return_value=b'test-photo'), \
                        patch.object(module.Path, 'read_text', autospec=True,
                                     side_effect=lambda path: json.dumps({'listings': [item]})
                                     if path.name == 'listings.json' else json.dumps({'assets': []})):
                    if actor == 'seller' and interrupted == 'publication':
                        decision_key = resumed.journal_key('identity', 'POST', review_path + '/decision',
                                                           'operator', 0)
                        decision = resumed.state['call_journal'][decision_key]
                        decision_body = decision['body']
                        decision['body'] = {**decision_body, 'assignment_revision': 99}
                        with self.assertRaisesRegex(RuntimeError, 'journal request mismatch'):
                            resumed.prepare_reviewed_stock()
                        self.assertEqual(posts, [])
                        decision['body'] = decision_body

                        operator = resumed.state['accounts']['operator']
                        operator['account']['id'] = 'test-other-reviewer'
                        with self.assertRaisesRegex(RuntimeError, 'journal request mismatch'):
                            resumed.prepare_reviewed_stock()
                        self.assertEqual(posts, [])
                        operator['account']['id'] = 'test-reviewer'

                    if wrong_quote:
                        with self.assertRaisesRegex(TimeoutError, 'Listing read interrupted'):
                            resumed.prepare_reviewed_stock()
                    else:
                        resumed.prepare_reviewed_stock()
                if wrong_quote:
                    resumed = module.Walkthrough('http://example.test', 'native', folder)
                    resumed.phase = 'publication'
                    first_post = next(call for call in self.client.request.call_args_list
                                      if call.args == ('POST', '/api/web/v1/catalog' + publish_route))
                    self.client.request.reset_mock()
                    with patch.object(resumed, 'login'), \
                            patch.object(resumed, 'read_demo_listing', side_effect=lambda *_: row.copy()), \
                            patch.object(module.base64, 'b64encode', return_value=b'test-photo'), \
                            patch.object(module.Path, 'read_text', autospec=True,
                                         side_effect=lambda path: json.dumps({'listings': [item]})
                                         if path.name == 'listings.json' else json.dumps({'assets': []})):
                        for field, value in (
                            ('revision', 8),
                            ('fee_snapshot', {'id': 'test-other-quote'}),
                            ('rules_version', 'test-other-rules'),
                        ):
                            with self.subTest(pending_field=field):
                                original = row[field]
                                row[field] = value
                                with self.assertRaisesRegex(RuntimeError, 'pending publication terms differ'):
                                    resumed.has_legacy_review_probe(listing_id, 7, publication)
                                row[field] = original
                                self.assertEqual(len(posts), 1)
                        self.client.request.reset_mock()
                        resumed.prepare_reviewed_stock()
                    retry = next(call for call in self.client.request.call_args_list
                                 if call.args == first_post.args)
                    self.assertEqual(retry, first_post)
                if actor == 'seller' and interrupted == 'publication':
                    decision_key = resumed.journal_key('identity', 'POST', review_path + '/decision',
                                                       'operator', 'decide-listing-review:' + listing_id)
                    decision = resumed.state['call_journal'][decision_key]
                    self.assertEqual(decision['operation_id'], 'test-original-0')
                    self.assertEqual(decision['binding']['account_id'], 'test-reviewer')
                self.assertEqual(row['status'], 'published')
                self.assertEqual(len(posts), 2)
                self.assertEqual(len(quote_retries), int(interrupted == 'quote' or wrong_quote))
                expected_review = ['submissions', 'assignment', 'decision'] if review_pending else []
                if interrupted == 'challenge':
                    expected_review.insert(0, 'challenges')
                self.assertEqual(review_actions, expected_review)
                if review_pending:
                    challenge_key = resumed.journal_key('identity', 'POST', review_path + '/challenges',
                                                        actor, 'listing-review-challenge:' + listing_id)
                    self.assertEqual(resumed.state['call_journal'][challenge_key]['operation_id'],
                                     'test-original-0')
                requests = [call for call in self.client.request.call_args_list
                            if call.args[1].startswith('/api/web/v1/catalog/')]
                methods = [call.args[0] for call in requests]
                first_post = methods.index('POST')
                if wrong_quote:
                    self.assertEqual(methods[first_post - 1:], ['GET', 'POST'])
                else:
                    self.assertEqual(methods[first_post - 1:], ['GET', 'POST', 'GET', 'POST'])
                    self.assertEqual(requests[first_post], requests[first_post + 2])
                self.assertEqual(requests[first_post].kwargs['headers']['Authorization'], 'Bearer test-renewed-token')
                reviewed_key = resumed.journal_key('catalog', 'POST', publish_route, actor,
                                                   f'publish:{listing_id}:7:reviewed')
                self.assertEqual(resumed.state['call_journal'][reviewed_key]['operation_id'],
                                 posts[0])
                if wrong_quote:
                    saved = resumed.state['call_journal']
                    pending_key = resumed.journal_key('catalog', 'POST', publish_route, actor, 'unreviewed')
                    rejected_key = resumed.journal_key('catalog', 'POST', publish_route, actor, 'reviewed')
                    quote_key = resumed.journal_key('pricing', 'POST', '/v1/quotes', actor,
                                                    f'publication-quote:{listing_id}:7')
                    self.assertEqual(saved[pending_key], journal[pending_key])
                    self.assertEqual(saved[rejected_key], journal[rejected_key])
                    self.assertEqual(saved[quote_key]['body'], quote_body)
                    self.assertEqual(saved[reviewed_key]['body'], publication)

    def test_legacy_quote_requires_saved_binding(self):
        self.walk.phase = 'publication'
        self.walk.state['accounts']['dealer']['account'] = {'id': 'test-dealer'}
        body = {'subject_id': 'test-listing', 'subject_revision': 7,
                'purpose': 'purchase', 'price_minor': 100}
        operation = 'publication-quote:test-listing:7'
        key = self.walk.journal_key('pricing', 'POST', '/v1/quotes', 'dealer', 0)
        entry = {'service': 'pricing', 'method': 'POST', 'route': '/v1/quotes',
                 'body': body, 'headers': {}, 'operation_id': 'test-legacy-key',
                 'response': {'id': 'test-quote'}, 'status': 201}
        journal = self.walk.state['call_journal'] = {key: entry}
        with self.assertRaisesRegex(RuntimeError, 'original binding is unavailable'):
            self.walk.call('pricing', 'POST', '/v1/quotes', 'dealer', body,
                           operation=operation, business='test-business')
        self.assertEqual(list(journal), [key])
        self.assertNotIn('binding', entry)

        entry['binding'] = {'account_id': 'test-dealer', 'business': 'test-business'}
        with self.assertRaisesRegex(RuntimeError, 'journal request mismatch'):
            self.walk.call('pricing', 'POST', '/v1/quotes', 'dealer', body,
                           operation=operation, business='test-other-business')
        self.assertEqual(self.walk.call('pricing', 'POST', '/v1/quotes', 'dealer', body,
                                       operation=operation, business='test-business'), entry['response'])
        semantic_key = self.walk.journal_key('pricing', 'POST', '/v1/quotes', 'dealer', operation)
        self.assertEqual(list(journal), [semantic_key])
        self.assertEqual(journal[semantic_key]['operation_id'], 'test-legacy-key')
        self.client.request.assert_not_called()

    def test_legacy_command_keeps_original_actor_across_restarts(self):
        actor = 'buyer-a'
        original_id = 'test-original-buyer'
        replacement = {'account': {'id': 'test-replacement-buyer'}, 'access_token': 'test-replacement-token'}
        route = '/v1/directory/choices'
        body = {'organization_id': 'test-business', 'expected_revision': 0}
        for renewal in ('login', 'refresh', 'fresh', 'unauthorized'):
            with self.subTest(renewal=renewal):
                folder = self.run / renewal
                walk = module.Walkthrough('http://example.test', 'native', folder)
                walk.phase = 'directory'
                expiry = module.base64.urlsafe_b64encode(b'{"exp":0}').decode().rstrip('=')
                session = {'account': {'id': original_id}, 'access_token': f'test.{expiry}.signature'}
                if renewal == 'refresh':
                    session['refresh_cookie'] = 'test-refresh-cookie'
                walk.state['accounts'] = {actor: session}
                legacy_key = walk.journal_key('service-operations', 'POST', route, actor, 0)
                entry = {'service': 'service-operations', 'method': 'POST', 'route': route,
                         'body': body, 'headers': {}, 'operation_id': 'test-original-key'}
                walk.state['call_journal'] = {legacy_key: entry}
                walk.save()

                endpoint = 'refresh' if renewal == 'refresh' else 'login'
                auth_request = ('POST', '/api/web/v1/identity/v1/accounts/' + endpoint)
                read_request = ('GET', '/api/web/v1/service-operations/v1/directory/choices/current')
                for _ in range(2):
                    resumed = module.Walkthrough('http://example.test', 'native', folder)
                    self.client.request.reset_mock()
                    response = module.httpx.Response(200, json=replacement)
                    with self.assertRaisesRegex(RuntimeError, 'account changed during renewal'):
                        if renewal == 'unauthorized':
                            self.client.request.side_effect = [module.httpx.Response(401), response]
                            resumed.call('service-operations', 'GET', route + '/current', actor)
                        else:
                            self.client.request.side_effect = [response]
                            resumed.login(actor, fresh=renewal == 'fresh')
                    expected = [read_request, auth_request] if renewal == 'unauthorized' else [auth_request]
                    self.assertEqual([request.args for request in self.client.request.call_args_list], expected)
                    self.assertEqual(resumed.state['accounts'][actor], session)
                    saved = json.loads(resumed.path.read_text())
                    self.assertEqual(saved['accounts'][actor], session)
                    self.assertEqual(saved['call_journal'], {legacy_key: entry})

                resumed = module.Walkthrough('http://example.test', 'native', folder)
                resumed.phase = 'directory'
                renewed = {'account': {'id': original_id}, 'access_token': 'test-renewed-token'}
                self.client.cookies.get.return_value = 'test-renewed-cookie'
                self.client.request.side_effect = [
                    module.httpx.Response(200, json=renewed),
                    module.httpx.Response(201, json={'revision': 1}),
                ]
                resumed.login(actor, fresh=True)
                resumed.call('service-operations', 'POST', route, actor, body,
                             operation='directory-choice:test-business')
                headers = self.client.request.call_args.kwargs['headers']
                self.assertEqual(headers['Idempotency-Key'], entry['operation_id'])
                self.assertEqual(headers['Authorization'], 'Bearer test-renewed-token')

    def test_contact_challenge_resumes_with_fresh_proof_and_original_key(self):
        self.walk.state['accounts']['seller']['account'] = {'id': 'test-seller'}
        self.walk.phase = 'contacts'
        contact = module.httpx.Response(200, json={'email_verified': False, 'revision': 7})
        verified = module.httpx.Response(200, json={'email_verified': True, 'email_sample': True})
        self.client.request.side_effect = [
            contact, module.httpx.Response(200, json={'proof': 'test-expired-proof'}),
            TimeoutError('Challenge response lost'),
            contact, module.httpx.Response(200, json={'proof': 'test-current-proof'}),
            module.httpx.Response(201, json={'id': 'test-challenge'}),
            module.httpx.Response(200, json={'code': 'test-verification-code'}), verified,
            verified, verified, verified, verified,
        ]
        with patch.object(self.walk, 'login'):
            with self.assertRaisesRegex(TimeoutError, 'Challenge response lost'):
                self.walk.contacts()
        resumed = module.Walkthrough('http://example.test', 'native', self.run)
        resumed.phase = 'contacts'
        with patch.object(resumed, 'login', side_effect=lambda name: resumed.state['accounts'].setdefault(
                name, {'access_token': 'test-access-token'})):
            resumed.contacts()
        first, retry = [call for call in self.client.request.call_args_list
                        if call.args[1].endswith('/v1/contacts/challenges')]
        self.assertEqual(first.kwargs['headers']['Idempotency-Key'],
                         retry.kwargs['headers']['Idempotency-Key'])
        self.assertEqual(first.kwargs['json']['proof'], 'test-expired-proof')
        self.assertEqual(retry.kwargs['json'], {**first.kwargs['json'], 'proof': 'test-current-proof'})
        journal = json.dumps(resumed.state['call_journal'])
        self.assertNotIn('test-expired-proof', journal)
        self.assertNotIn('test-current-proof', journal)
        self.assertNotIn('/v1/accounts/reauthenticate', journal)

    def test_publication_reconciliation_rejects_replacement_account(self):
        path = '/v1/seller/listings/test-listing'
        selection = '?organization_id=business-reference'
        route = path + '/publish' + selection
        body = {'fee_quote_id': 'test-quote', 'rules_version': 'usd-v2'}
        headers = {'If-Match': '7'}
        for legacy in (False, True):
            with self.subTest(legacy=legacy):
                walk = module.Walkthrough('http://example.test', 'native', self.run / str(legacy))
                walk.state['accounts'] = {'dealer': {
                    'access_token': 'test-original-token', 'account': {'id': 'test-dealer'},
                    'refresh_cookie': 'test-refresh-cookie'}}
                walk.state['businesses'] = {'dealer': {'id': 'business-reference'}}
                walk.save()
                walk = module.Walkthrough('http://example.test', 'native', walk.path.parent)
                walk.phase = 'publication'
                journal = walk.state.setdefault('call_journal', {})
                semantic_key = walk.journal_key('catalog', 'POST', route, 'dealer',
                                                'publish:test-listing:7:reviewed')
                responses = []
                expected_requests = []
                if legacy:
                    old_key = walk.journal_key('catalog', 'POST', route, 'dealer', 'reviewed')
                    journal[old_key] = {
                        'service': 'catalog', 'method': 'POST', 'route': route,
                        'body': {**body, 'fee_quote_id': 'test-other-quote'},
                        'headers': headers, 'operation_id': 'test-original-key'}
                    journal[walk.journal_key('pricing', 'POST', '/v1/quotes', 'dealer', 0)] = {
                        'service': 'pricing', 'method': 'POST', 'route': '/v1/quotes',
                        'body': {'subject_id': 'test-other-listing'},
                        'response': {'id': 'test-other-quote', 'owner_id': 'test-dealer'}}
                    self.client.request.reset_mock()
                    walk.state['accounts']['dealer']['account']['id'] = 'test-replacement-dealer'
                    with self.assertRaisesRegex(RuntimeError, 'original binding is unavailable'):
                        walk.publish_listing(path, selection, 'dealer', body, headers, 'test-listing:7')
                    self.client.request.assert_not_called()
                    self.assertIn(old_key, journal)
                    self.assertNotIn(semantic_key, journal)
                    walk.state['accounts']['dealer']['account']['id'] = 'test-dealer'
                    walk.state['businesses']['dealer']['id'] = 'test-other-business'
                    with self.assertRaisesRegex(RuntimeError, 'original binding is unavailable'):
                        walk.publish_listing(path, selection, 'dealer', body, headers, 'test-listing:7')
                    self.client.request.assert_not_called()
                    walk.state['businesses']['dealer']['id'] = 'business-reference'
                else:
                    responses.append(module.httpx.Response(503, json={'error': {'code': 'unavailable'}}))
                    expected_requests.append(('POST', '/api/web/v1/catalog' + route))
                responses.extend([
                    module.httpx.Response(401),
                    module.httpx.Response(200, json={
                        'account': {'id': 'test-replacement-dealer'},
                        'access_token': 'test-replacement-token'}),
                    module.httpx.Response(200, json={
                        'id': 'test-listing', 'revision': 7 if legacy else 8,
                        'status': 'draft' if legacy else 'published'}),
                ])
                expected_requests.extend([
                    ('GET', '/api/web/v1/catalog' + path + selection),
                    ('POST', '/api/web/v1/identity/v1/accounts/refresh'),
                ])
                self.client.request.reset_mock()
                self.client.request.side_effect = responses
                with self.assertRaisesRegex(RuntimeError, 'account changed during renewal'):
                    walk.publish_listing(path, selection, 'dealer', body, headers, 'test-listing:7')
                self.assertEqual([call.args for call in self.client.request.call_args_list],
                                 expected_requests)
                self.assertEqual(walk.state['accounts']['dealer']['account']['id'], 'test-dealer')
                if legacy:
                    self.assertIn(old_key, journal)
                    self.assertNotIn(semantic_key, journal)
                else:
                    self.assertNotIn('response', journal[semantic_key])

    def test_unknown_publication_reconciles_with_bounded_exact_retry(self):
        self.walk.state['accounts']['dealer']['account'] = {'id': 'test-dealer'}
        unavailable = module.httpx.Response(503, json={'error': {'code': 'unavailable'}})
        draft = module.httpx.Response(200, json={'id': 'test-listing', 'revision': 7, 'status': 'draft'})
        published_row = {'id': 'test-listing', 'revision': 8, 'status': 'published',
                         'fee_snapshot': {'id': 'test-quote'}, 'rules_version': 'usd-v2'}
        published = module.httpx.Response(200, json=published_row)
        revised = module.httpx.Response(200, json={'id': 'test-listing', 'revision': 8, 'status': 'draft'})
        conflict = module.httpx.Response(409, json={'error': {'code': 'fee_quote_mismatch'}})
        cases = (
            ([unavailable, published], None),
            ([unavailable, draft, unavailable, published], None),
            ([unavailable, draft, unavailable, draft], 503),
            ([unavailable, revised], 503),
            ([unavailable, draft, conflict], 409),
        )
        for index, (responses, error_status) in enumerate(cases):
            with self.subTest(index=index):
                walk = module.Walkthrough('http://example.test', 'native', self.run / str(index))
                walk.state = self.walk.state.copy()
                walk.phase = 'publication'
                self.client.request.reset_mock()
                self.client.request.side_effect = responses
                command = ('/v1/seller/listings/test-listing', '?organization_id=business-reference',
                           'dealer', {'fee_quote_id': 'test-quote', 'rules_version': 'usd-v2'},
                           {'If-Match': '7'}, 'test-listing:7')
                if error_status is None:
                    self.assertEqual(walk.publish_listing(*command)['status'], 'published')
                else:
                    with self.assertRaises(module.UnexpectedResponse) as error:
                        walk.publish_listing(*command)
                    self.assertEqual(error.exception.status, error_status)
                requests = self.client.request.call_args_list
                self.assertEqual(len(requests), len(responses))
                self.assertEqual([call.args[0] for call in requests], ['POST', 'GET', 'POST', 'GET'][:len(responses)])
                self.assertEqual(requests[1].args[1], '/api/web/v1/catalog' + command[0] + command[1])
                if len(requests) > 2:
                    self.assertEqual(requests[0], requests[2])
                entry, = walk.state['call_journal'].values()
                self.assertNotIn('response', entry)

        self.walk.phase = 'publication'
        for change in ({'revision': 9}, {'fee_snapshot': {'id': 'test-other-quote'}},
                       {'fee_snapshot': None}, {'rules_version': 'test-other-rules'}):
            with self.subTest(change=change):
                self.client.request.reset_mock()
                self.client.request.side_effect = [
                    unavailable, module.httpx.Response(200, json={**published_row, **change})]
                with self.assertRaisesRegex(RuntimeError, 'published terms differ'):
                    self.walk.publish_listing(
                        '/v1/seller/listings/test-listing', '?organization_id=business-reference',
                        'dealer', {'fee_quote_id': 'test-quote', 'rules_version': 'usd-v2'},
                        {'If-Match': '7'}, 'test-listing:7')
                self.assertEqual([call.args[0] for call in self.client.request.call_args_list],
                                 ['POST', 'GET'])
                entry, = self.walk.state['call_journal'].values()
                self.assertNotIn('response', entry)

    def test_publication_reconciliation_waits_for_catalog_cooldown(self):
        for recovery_time in (10, None):
            with self.subTest(recovery_time=recovery_time):
                walk = module.Walkthrough('http://example.test', 'native',
                                          self.run / str(recovery_time))
                walk.state['accounts'] = {'dealer': {
                    'account': {'id': 'test-dealer'}, 'access_token': 'test-dealer-token'}}
                walk.phase = 'publication'
                now = 0
                path = '/v1/seller/listings/test-listing'
                selected = '?organization_id=business-reference'
                publication = {'fee_quote_id': 'test-quote', 'rules_version': 'usd-v2'}
                committed = None
                reads = []

                def sleep(seconds):
                    nonlocal now
                    now += seconds

                def request(method, route, **kwargs):
                    nonlocal committed
                    if method == 'POST':
                        self.assertIsNone(committed)
                        self.assertEqual(kwargs['json'], publication)
                        committed = {'id': 'test-listing', 'revision': 8, 'status': 'published',
                                     'fee_snapshot': {'id': publication['fee_quote_id']},
                                     'rules_version': publication['rules_version']}
                    else:
                        self.assertEqual(method, 'GET')
                        self.assertEqual(route, '/api/web/v1/catalog' + path + selected)
                        self.assertGreater(kwargs['timeout'], 0)
                        self.assertLessEqual(now + kwargs['timeout'], module.PUBLICATION_READ_BUDGET)
                        reads.append(now)
                        if recovery_time is not None and now >= recovery_time:
                            return module.httpx.Response(200, json=committed)
                    return module.httpx.Response(503, json={'error': {'code': 'unavailable'}})

                self.client.request.reset_mock()
                self.client.request.side_effect = request
                command = (path, selected, 'dealer', publication, {'If-Match': '7'}, 'test-listing:7')
                with patch.object(module.time, 'monotonic', side_effect=lambda: now), \
                        patch.object(module.time, 'sleep', side_effect=sleep):
                    if recovery_time is None:
                        with self.assertRaises(module.UnexpectedResponse) as error:
                            walk.publish_listing(*command)
                        self.assertEqual((error.exception.status, error.exception.code), (503, 'unavailable'))
                    else:
                        result = walk.publish_listing(*command)
                        self.assertEqual(result, committed)
                self.assertEqual(reads[0], 0)
                self.assertEqual(reads[-1], recovery_time if recovery_time is not None
                                 else module.PUBLICATION_READ_BUDGET - module.PUBLICATION_READ_INTERVAL)
                self.assertEqual([call.args[0] for call in self.client.request.call_args_list],
                                 ['POST'] + ['GET'] * len(reads))
                entry, = walk.state['call_journal'].values()
                self.assertNotIn('response', entry)

    def test_publication_restart_rejects_newer_draft_before_quoting(self):
        fixtures = json.loads((module.ROOT / 'demo/listings.json').read_text())['listings']
        item = next(row for row in fixtures if row['seller_type'] == 'dealer')
        self.walk.state['accounts']['dealer']['account'] = {'id': 'test-dealer'}
        self.walk.phase = 'publication'
        listing = {'id': 'test-listing', 'status': 'draft', 'revision': 7,
                   'photo_ids': ['test-photo'], 'facts': {'price_minor': item['price_minor']}}
        newer = module.httpx.Response(200, json={**listing, 'revision': 8})
        self.client.request.side_effect = [
            module.httpx.Response(201, json=listing),
            module.httpx.Response(200, json=listing),
            module.httpx.Response(201, json={'id': 'test-quote', 'schedule_id': 'usd-v2'}),
            module.httpx.Response(503, json={'error': {'code': 'unavailable'}}),
            newer,
        ]
        with patch.object(module.Path, 'read_text', autospec=True,
                          side_effect=lambda path: json.dumps({'listings': [item]})
                          if path.name == 'listings.json' else json.dumps({'assets': []})):
            with patch.object(self.walk, 'login'):
                with self.assertRaises(module.UnexpectedResponse) as error:
                    self.walk.prepare_reviewed_stock()
            self.assertEqual(error.exception.status, 503)

        resumed = module.Walkthrough('http://example.test', 'native', self.run)
        resumed.phase = 'publication'
        original_journal = json.loads(json.dumps(resumed.state['call_journal']))
        self.client.request.reset_mock()
        self.client.request.side_effect = [newer]
        with patch.object(resumed, 'login'), patch.object(
            module.Path, 'read_text', autospec=True,
            side_effect=lambda path: json.dumps({'listings': [item]})
            if path.name == 'listings.json' else json.dumps({'assets': []}),
        ):
            with self.assertRaisesRegex(RuntimeError, 'unresolved publication revision changed'):
                resumed.prepare_reviewed_stock()
        self.assertEqual([call.args for call in self.client.request.call_args_list], [
            ('GET', '/api/web/v1/catalog/v1/seller/listings/test-listing?organization_id=business-reference'),
        ])
        self.assertEqual(resumed.state['call_journal'], original_journal)

    def test_publication_plan_and_real_result_checks(self):
        rows = [{'id': str(number), 'is_demo': True, 'status': 'published'}
                for number in range(6)]
        with patch.object(self.walk, 'login'), patch.object(self.walk, 'call', side_effect=[
            {'items': rows[:3]}, {'items': rows[3:5]}, {'items': rows[5:]}, {'items': [{'demo': True}]}]), \
                patch.object(self.walk, 'prepare_reviewed_stock') as prepare:
            self.walk.publication()
        prepare.assert_called_once()
        self.assertEqual(self.walk.state['listings'], rows)
        self.assertEqual(stat.S_IMODE(self.walk.path.stat().st_mode), 0o600)
        self.assertNotIn('private-token', json.dumps(self.walk.evidence))

    def test_incomplete_publication_is_rejected(self):
        with patch.object(self.walk, 'login'), patch.object(self.walk, 'call', return_value={'items': []}), \
                patch.object(self.walk, 'prepare_reviewed_stock'):
            with self.assertRaises(AssertionError):
                self.walk.publication()

    def test_bootstrap_fresh_login_and_checkpoint(self):
        events = []
        def login(name, *, fresh=False):
            self.assertTrue(fresh)
            events.append(name)
            self.walk.state['accounts'][name] = {'principal': {
                'permissions': [] if len(events) == 1 else ['identity.businesses.manage']}}
        with patch.object(self.walk, 'login', side_effect=login), \
                patch.object(module.subprocess, 'run', return_value=Mock(returncode=0)) as process:
            self.walk.bootstrap()
            self.walk.bootstrap()
        self.assertEqual(events, ['operator', 'operator', 'operator'])
        process.assert_called_once()
        command = process.call_args.args[0]
        self.assertEqual(command[1:3], ['-m', 'service_app.bootstrap_operator'])
        self.assertNotIn('docker', command)
        self.assertEqual(process.call_args.kwargs['cwd'], self.run)

    def test_failure_redacts_output_and_does_not_seal(self):
        with patch.object(self.walk, 'login', side_effect=self.unprivileged_login), \
                patch.object(module.subprocess, 'run', return_value=Mock(
                returncode=1, stdout='private-token', stderr='private-database')):
            with self.assertRaisesRegex(RuntimeError, '^Local command failed;') as caught:
                self.walk.bootstrap()
        self.assertNotIn('private-', str(caught.exception))
        self.assertNotIn('operator_bootstrapped', self.walk.state)
        self.assertEqual(self.walk.evidence, [{'transport': 'native', 'status': 1}])

    def unprivileged_login(self, name, *, fresh=False):
        self.walk.state['accounts'][name] = {'principal': {'permissions': []}}

    def test_timeout_is_redacted_and_pending_retry_does_not_execute(self):
        with patch.object(self.walk, 'login', side_effect=self.unprivileged_login), \
                patch.object(module.subprocess, 'run', side_effect=module.subprocess.TimeoutExpired(
                    ['private-command'], 120, output='private-token', stderr='private-database')) as process:
            with self.assertRaisesRegex(RuntimeError, '^Local command timed out;') as caught:
                self.walk.bootstrap()
            self.assertEqual(process.call_args.kwargs['timeout'], 120)
            self.assertNotIn('private-', str(caught.exception))
            self.assertIsNone(caught.exception.__cause__)
            self.assertTrue(json.loads(self.walk.path.read_text())['operator_bootstrap_pending'])
            with self.assertRaisesRegex(RuntimeError, 'unresolved'):
                self.walk.bootstrap()
            process.assert_called_once()
        self.assertEqual(self.walk.evidence, [{'transport': 'native', 'status': 'timeout'}])

    def test_committed_command_without_checkpoint_reconciles_current_authority(self):
        for pending in (False, True):
            self.walk.state.pop('operator_bootstrapped', None)
            self.walk.state['operator_bootstrap_pending'] = pending
            def login(name, *, fresh=False):
                self.assertTrue(fresh)
                self.walk.state['accounts'][name] = {'principal': {
                    'permissions': ['identity.businesses.manage']}}
            with patch.object(self.walk, 'login', side_effect=login), \
                    patch.object(module.subprocess, 'run') as process:
                self.walk.bootstrap()
            process.assert_not_called()
            self.assertTrue(self.walk.state['operator_bootstrapped'])
            self.assertNotIn('operator_bootstrap_pending', self.walk.state)

    def test_checkpoint_failure_retains_pending_for_authority_reconciliation(self):
        events = []
        def login(name, *, fresh=False):
            events.append(name)
            self.walk.state['accounts'][name] = {'principal': {
                'permissions': [] if len(events) == 1 else ['identity.businesses.manage']}}
        save = self.walk.save
        def save_until_committed():
            if self.walk.state.get('operator_bootstrapped'):
                raise OSError('Checkpoint unavailable')
            save()
        with patch.object(self.walk, 'login', side_effect=login), \
                patch.object(self.walk, 'save', side_effect=save_until_committed), \
                patch.object(module.subprocess, 'run', return_value=Mock(returncode=0)) as process:
            with self.assertRaises(OSError):
                self.walk.bootstrap()
        self.walk.state = json.loads(self.walk.path.read_text())
        self.assertTrue(self.walk.state['operator_bootstrap_pending'])
        with patch.object(self.walk, 'login', side_effect=login), \
                patch.object(module.subprocess, 'run') as retry:
            self.walk.bootstrap()
        process.assert_called_once()
        retry.assert_not_called()

    def test_proposed_competition_contract_not_provider_compatibility(self):
        # Local expectations only; current provider equal-ceiling revision is deferred.
        self.walk.state['auctions'] = {'DEMO-WATCH-01': {'auction_id': 'lot'}}
        prices = [10000, 11000, 12000, 16000, 20000, 20000]
        leaders = ['buyer-a', 'buyer-b', 'buyer-a', 'buyer-a', 'buyer-b', 'buyer-b']
        for wrong_leader, extra_bid in ((False, False), (True, False), (False, True)):
            index = -1
            def call(service, method, route, actor=None, body=None, **kwargs):
                nonlocal index
                if route.endswith('/history'):
                    return {'items': [{'amount_minor': 20000}] if extra_bid and index == 5 else [],
                            'has_more': False}
                if method == 'POST':
                    index += 1
                    return {'status': 'succeeded'}
                if route == '/v1/my-bids':
                    if index == 0 and actor == 'buyer-b':
                        return {'items': []}
                    leading = actor == leaders[index]
                    if wrong_leader and index == 4:
                        leading = not leading
                    return {'items': [{'auction_id': 'lot',
                                       'my_status': 'leading' if leading else 'outbid'}]}
                return {'revision': 1, 'current_minor': prices[max(index, 0)]}
            with patch.object(self.walk, 'login'), patch.object(self.walk, 'wait_for_live'), \
                    patch.object(self.walk, 'quote', return_value={'id': 'quote'}), \
                    patch.object(self.walk, 'call', side_effect=call):
                if wrong_leader or extra_bid:
                    with self.assertRaises(AssertionError):
                        self.walk.bids()
                else:
                    self.walk.bids()

    def test_main_closes_client_on_timeout_and_evidence_write_failure(self):
        for write_failure in (False, True):
            self.client.close.reset_mock()
            def timeout():
                self.walk.execute(['private-command'], {})
            with patch.object(module, 'Walkthrough', return_value=self.walk), \
                    patch.object(module.sys, 'argv', ['walkthrough', 'all', '--backend',
                                                     'native', '--run-dir', str(self.run)]), \
                    patch.object(self.walk, 'all', side_effect=timeout), \
                    patch.object(module.subprocess, 'run', side_effect=module.subprocess.TimeoutExpired(
                        ['private-command'], 120, output='private-token')):
                if write_failure:
                    with patch.object(Path, 'write_text', side_effect=OSError('Evidence unavailable')):
                        with self.assertRaises(OSError):
                            module.main()
                else:
                    with self.assertRaisesRegex(RuntimeError, 'timed out'):
                        module.main()
                    evidence = (self.run / 'all-evidence.json').read_text()
                    self.assertNotIn('private-', evidence)
                    self.assertIn('timeout', evidence)
            self.client.close.assert_called_once()

    def test_pending_mutations_reuse_exact_command_after_restart(self):
        for service, route in (('auction', '/v1/auctions/lot/bids'),
                               ('orders', '/v1/reservations')):
            with self.subTest(service=service):
                self.walk.state = {'accounts': {'buyer-a': {'access_token': 'private-token'}}}
                self.walk.phase = 'bids' if service == 'auction' else 'purchases'
                self.client.request.side_effect = TimeoutError('Uncertain response')
                original = {'expected_revision': 1, 'quote_id': 'retained-quote'}
                with self.assertRaises(TimeoutError):
                    self.walk.call(service, 'POST', route, 'buyer-a', original, operation='fixture-command')
                first = self.client.request.call_args.kwargs
                resumed = module.Walkthrough('http://example.test', 'native', self.run)
                resumed.phase = self.walk.phase
                response = Mock(status_code=200, headers={})
                response.json.return_value = {'status': 'succeeded'}
                self.client.request.side_effect = None
                self.client.request.return_value = response
                self.client.request.reset_mock()
                with self.assertRaisesRegex(RuntimeError, 'journal request mismatch'):
                    resumed.call(service, 'POST', route, 'buyer-a', {'expected_revision': 99},
                                 operation='fixture-command')
                self.client.request.assert_not_called()
                resumed.state['accounts']['buyer-a']['access_token'] = 'test-renewed-token'
                resumed.call(service, 'POST', route, 'buyer-a', original, operation='fixture-command')
                retry = self.client.request.call_args.kwargs
                self.assertEqual(first['headers']['Idempotency-Key'],
                                 retry['headers']['Idempotency-Key'])
                self.assertEqual(retry['json'], original)
                self.assertEqual(retry['headers']['Authorization'], 'Bearer test-renewed-token')
                self.client.request.reset_mock()
                self.assertEqual(resumed.call(service, 'POST', route, 'buyer-a', original, operation='fixture-command'),
                                 {'status': 'succeeded'})
                self.client.request.assert_not_called()
                self.assertEqual(stat.S_IMODE(resumed.path.stat().st_mode), 0o600)
                self.assertNotIn('private-token', json.dumps(resumed.evidence))

    def test_auction_phase_resumes_second_watch_without_aliasing_first(self):
        self.check_auction_resume(legacy=False)

    def test_auction_phase_resumes_original_journal_with_original_key(self):
        self.check_auction_resume(legacy=True)

    def check_auction_resume(self, *, legacy):
        self.walk.state = {'accounts': {'seller': {'account': {'id': 'test-seller'},
                                                  'access_token': 'test-seller-token'}},
                           'businesses': {'dealer': {'id': 'business'}},
                           'listings': [{'id': reference, 'facts': {'reference': reference}}
                                        for reference in ('DEMO-WATCH-01', 'DEMO-WATCH-03')]}
        def accepted(identifier):
            response = Mock(status_code=200, headers={})
            response.json.return_value = {'status': 'succeeded', 'auction_id': identifier}
            return response
        self.client.request.side_effect = [accepted('first'), TimeoutError()]
        with patch.object(self.walk, 'login'):
            with self.assertRaises(TimeoutError):
                self.walk.run_phase('auctions')
        pending = self.client.request.call_args.kwargs
        key = json.dumps(['auctions', 'auction', 'POST', '/v1/auctions', 'seller', 'auction:DEMO-WATCH-03'])
        if legacy:
            for entry in self.walk.state['call_journal'].values():
                del entry['binding']
            del self.walk.state['planned_inputs']
            self.walk.save()
        resumed = module.Walkthrough('http://example.test', 'native', self.run)
        self.client.request.reset_mock()
        resumed.state['accounts']['seller']['account']['id'] = 'test-other-seller'
        with patch.object(resumed, 'login'):
            with self.assertRaisesRegex(RuntimeError, 'journal request mismatch'):
                resumed.run_phase('auctions')
        self.client.request.assert_not_called()
        resumed.state['accounts']['seller']['account']['id'] = 'test-seller'
        self.client.request.side_effect = [accepted('second')]
        with patch.object(resumed, 'login'):
            resumed.run_phase('auctions')
        retried = self.client.request.call_args.kwargs
        self.assertEqual(pending['json'], retried['json'])
        self.assertEqual(pending['headers'], retried['headers'])
        self.assertEqual(resumed.state['call_journal'][key]['binding'],
                         {'account_id': 'test-seller', 'business': None})
        self.assertEqual(resumed.state['auctions']['DEMO-WATCH-01']['auction_id'], 'first')
        self.assertEqual(resumed.state['auctions']['DEMO-WATCH-03']['auction_id'], 'second')

    def test_live_poll_reads_current_state_after_interruption(self):
        self.walk.phase = 'bids'
        scheduled = Mock(status_code=200, headers={})
        scheduled.json.return_value = {'status': 'scheduled'}
        live = Mock(status_code=200, headers={})
        live.json.return_value = {'status': 'live'}
        self.client.request.side_effect = [scheduled, TimeoutError()]
        with patch.object(module.time, 'sleep'):
            with self.assertRaises(TimeoutError):
                self.walk.wait_for_live('lot')
        self.client.request.side_effect = [live]
        self.walk.wait_for_live('lot')
        self.assertNotIn('call_journal', self.walk.state)

    def test_completed_bootstrap_rechecks_revoked_authority(self):
        self.walk.state['completed_phases'] = ['bootstrap']
        self.walk.state['operator_bootstrapped'] = True
        with patch.object(self.walk, 'login', side_effect=self.unprivileged_login), \
                patch.object(module.subprocess, 'run') as process:
            with self.assertRaisesRegex(RuntimeError, 'unresolved'):
                self.walk.run_phase('bootstrap')
        process.assert_not_called()

    def test_completed_phase_without_current_reads_is_incomplete(self):
        self.walk.state['completed_phases'] = ['request']
        with patch.object(self.walk, 'login'), patch.object(self.walk, 'request'):
            with self.assertRaisesRegex(RuntimeError, 'reconciliation unavailable'):
                self.walk.run_phase('request')

    def test_completed_publication_checks_current_stock_without_import(self):
        self.walk.state['completed_phases'] = ['publication']
        response = Mock(status_code=200, headers={})
        response.json.return_value = {'items': []}
        self.client.request.side_effect = None
        self.client.request.return_value = response
        def login(name, *, fresh=False):
            self.walk.state['accounts'][name] = {'access_token': name + '-private-token'}
        with patch.object(self.walk, 'login', side_effect=login), \
                patch.object(module.subprocess, 'run') as process:
            with self.assertRaises(AssertionError):
                self.walk.run_phase('publication')
        process.assert_not_called()
        self.assertEqual(self.client.request.call_count, 3)

    def test_verification_reads_ignore_old_journal_and_check_access(self):
        self.walk.phase = 'publication'
        route = '/v1/seller/listings'
        key = json.dumps(['publication', 'catalog', 'GET', route, 'seller', 0])
        self.walk.state['call_journal'] = {key: {
            'response': {'items': [{'status': 'published'}]}, 'status': 200}}
        response = Mock(status_code=403, headers={})
        self.client.request.side_effect = None
        self.client.request.return_value = response
        with self.assertRaises(AssertionError):
            self.walk.call('catalog', 'GET', route, 'seller')
        self.client.request.assert_called_once()
        self.assertEqual(self.walk.state['call_journal'][key]['status'], 200)

    def test_completed_contacts_reject_current_unverified_state(self):
        self.walk.state['completed_phases'] = ['contacts']
        with patch.object(self.walk, 'login'), patch.object(
                self.walk, 'call', return_value={'email_verified': False}) as call:
            with self.assertRaisesRegex(RuntimeError, 'Current contact unverified'):
                self.walk.run_phase('contacts')
        call.assert_called_once_with('identity', 'GET', '/v1/contacts', 'seller')

    def test_completed_phase_cannot_introduce_mutation(self):
        self.walk.phase = 'directory'
        self.walk.reconciling = True
        with self.assertRaisesRegex(RuntimeError, 'Unrecorded mutation'):
            self.walk.call('service-operations', 'POST', '/v1/directory/choices', operation='fixture-choice')
        self.client.request.assert_not_called()

    def test_bid_phase_recovers_lost_second_response(self):
        self.walk.state['auctions'] = {'DEMO-WATCH-01': {'auction_id': 'lot'}}
        prices = [10000, 11000, 12000, 16000, 20000, 20000]
        leaders = ['buyer-a', 'buyer-b', 'buyer-a', 'buyer-a', 'buyer-b', 'buyer-b']
        committed = {}
        index = -1
        lost = False
        uncertain = None

        def request(method, route, **kwargs):
            nonlocal index, lost, uncertain
            if method == 'POST':
                key = kwargs['headers']['Idempotency-Key']
                if key not in committed:
                    self.assertEqual(kwargs['json']['expected_revision'], index + 2)
                    index += 1
                    committed[key] = dict(kwargs['json'])
                    if index == 1 and not lost:
                        lost = True
                        uncertain = (key, dict(kwargs['json']))
                        raise TimeoutError('Response unavailable')
                else:
                    self.assertEqual(kwargs['json'], committed[key])
                result = {'status': 'succeeded'}
            elif route.endswith('/history'):
                result = {'items': [], 'has_more': False}
            elif route.endswith('/my-bids'):
                actor = kwargs['headers']['Authorization'].split()[-1]
                result = {'items': [{'auction_id': 'lot', 'my_status':
                          'leading' if actor == leaders[index] else 'outbid'}]}
            else:
                result = {'revision': index + 2, 'current_minor': prices[max(index, 0)]}
            response = Mock(status_code=200, headers={})
            response.json.return_value = result
            return response

        def login(name):
            self.walk.state['accounts'][name] = {'access_token': name}

        self.client.request.side_effect = request
        with patch.object(self.walk, 'login', side_effect=login), \
                patch.object(self.walk, 'wait_for_live'), \
                patch.object(self.walk, 'quote', return_value={'id': 'quote'}):
            with self.assertRaises(TimeoutError):
                self.walk.run_phase('bids')
        resumed = module.Walkthrough('http://example.test', 'native', self.run)
        self.walk = resumed
        with patch.object(resumed, 'login', side_effect=login), \
                patch.object(resumed, 'wait_for_live'), \
                patch.object(resumed, 'quote', return_value={'id': 'quote'}) as quote:
            resumed.run_phase('bids')
        self.assertEqual([call.args for call in quote.call_args_list if call.args[3] == 20000],
                         [('buyer-a', 'lot', 3, 20000), ('buyer-b', 'lot', 5, 20000)])
        self.assertEqual(len(committed), 6)
        self.assertEqual(committed[uncertain[0]], uncertain[1])
        self.assertIn('bids', resumed.state['completed_phases'])
        self.assertEqual(index, 5)

    def test_all_rechecks_completed_onboarding_before_pending_phase(self):
        self.walk.state.update({
            'completed_phases': ['accounts', 'bootstrap', 'onboard'],
            'businesses': {kind: {'id': kind} for kind in ('dealer', 'brand')},
            'application': {'id': 'application'}})
        self.walk.state['accounts'] = {name: {} for name in module.ACCOUNTS}
        permissions = ['identity.businesses.manage']
        capabilities = ['business.stock.write', 'business.jobs.write',
                        'business.records.read', 'business.staff.manage']

        def login(name, *, fresh=False):
            result = {'account': {'id': name}, 'principal': {'permissions': permissions}}
            self.walk.state['accounts'][name] = result
            return result

        def call(service, method, route, actor=None):
            self.assertEqual(method, 'GET')
            if route.endswith('/memberships'):
                kind = route.split('/')[-2]
                return {'items': [{'subject_id': name, 'state': 'active',
                                   'capabilities': capabilities}
                                  for name in [kind] + (['colleague'] if kind == 'dealer' else [])]}
            if route.endswith('/applications/me'):
                return {'application': {'id': 'application', 'status': 'approved'}}
            return {'kind': route.split('/')[-1], 'state': 'active'}

        with patch.object(self.walk, 'login', side_effect=login), \
                patch.object(self.walk, 'call', side_effect=call) as reads, \
                patch.object(self.walk, 'contacts', side_effect=TimeoutError('Pending contact')) as pending:
            with self.assertRaises(TimeoutError):
                self.walk.all()
        pending.assert_called_once()
        self.assertEqual(reads.call_count, 5)
        self.assertNotIn('contacts', self.walk.state['completed_phases'])
        permissions.clear()
        with patch.object(self.walk, 'login', side_effect=login), \
                patch.object(self.walk, 'call', side_effect=call), \
                patch.object(self.walk, 'contacts') as pending:
            with self.assertRaises(AssertionError):
                self.walk.run_phase('onboard')
        pending.assert_not_called()

    def test_authority_rejection_renews_named_actor_and_retries_once(self):
        for refresh_cookie in (None, 'seller-refresh'):
            for retry_status in (200, 401):
                with self.subTest(refresh_cookie=bool(refresh_cookie), retry_status=retry_status):
                    self.walk.state = {'accounts': {
                        'seller': {'access_token': 'old-token', 'refresh_cookie': refresh_cookie},
                        'dealer': {'access_token': 'dealer-token'}}}
                    self.walk.evidence = []
                    self.client.cookies.clear.reset_mock()
                    self.client.cookies.set.reset_mock()
                    self.client.cookies.get.return_value = 'renewed-refresh'
                    calls = []
                    renewed = {'access_token': 'new-token', 'account': {'id': 'seller'}}

                    def request(method, route, **kwargs):
                        calls.append((method, route, {**kwargs, 'headers': dict(kwargs['headers'])}))
                        status = 401 if len(calls) == 1 else 200 if len(calls) == 2 else retry_status
                        response = Mock(status_code=status, headers={})
                        response.json.return_value = dict(renewed) if len(calls) == 2 else {'email_verified': True}
                        return response

                    self.client.request.side_effect = request
                    if retry_status == 401:
                        with self.assertRaises(AssertionError):
                            self.walk.call('identity', 'GET', '/v1/contacts', 'seller')
                    else:
                        self.assertEqual(self.walk.call('identity', 'GET', '/v1/contacts', 'seller'),
                                         {'email_verified': True})
                    self.assertEqual(len(calls), 3)
                    endpoint = 'refresh' if refresh_cookie else 'login'
                    self.assertEqual(calls[1][:2], ('POST', '/api/web/v1/identity/v1/accounts/' + endpoint))
                    self.assertNotIn('Authorization', calls[1][2]['headers'])
                    self.assertEqual(calls[1][2]['json'], None if refresh_cookie else {
                        'email': 'seller.s1@example.test', 'password': module.PASSWORD})
                    self.client.cookies.clear.assert_called_once_with()
                    if refresh_cookie:
                        self.client.cookies.set.assert_called_once_with('bt_refresh', refresh_cookie)
                    else:
                        self.client.cookies.set.assert_not_called()
                    self.assertEqual(calls[2][:2], calls[0][:2])
                    original, retried = calls[0][2], calls[2][2]
                    self.assertEqual(original['headers']['Authorization'], 'Bearer old-token')
                    self.assertEqual(retried['headers']['Authorization'], 'Bearer new-token')
                    original['headers']['Authorization'] = retried['headers']['Authorization']
                    self.assertEqual(retried, original)
                    self.assertEqual(self.walk.state['accounts']['seller']['access_token'], 'new-token')
                    self.assertEqual(self.walk.state['accounts']['seller']['refresh_cookie'], 'renewed-refresh')
                    self.assertEqual(self.walk.state['accounts']['dealer']['access_token'], 'dealer-token')
                    self.assertEqual(json.loads(self.walk.path.read_text())['accounts'], self.walk.state['accounts'])
                    self.assertEqual([row['status'] for row in self.walk.evidence], [401, 200, retry_status])

    def test_unauthenticated_rejection_is_not_retried(self):
        self.client.request.side_effect = None
        self.client.request.return_value = Mock(status_code=401, headers={})
        with self.assertRaises(AssertionError):
            self.walk.call('identity', 'GET', '/v1/contacts')
        self.client.request.assert_called_once()
        self.client.cookies.clear.assert_not_called()

    def test_order(self):
        phases = ['accounts', 'bootstrap', 'onboard', 'contacts', 'publication',
                  'auctions', 'bids', 'purchases', 'directory', 'request']
        calls = []
        for phase in phases:
            setattr(self.walk, phase, lambda phase=phase: calls.append(phase))
        self.walk.all()
        self.assertEqual(calls, phases)

    def test_private_configuration_and_required_directory(self):
        with self.assertRaises(ValueError):
            module.Walkthrough('http://example.test', 'native')
        self.config.chmod(0o644)
        with self.assertRaisesRegex(ValueError, 'private'):
            self.walk.native_plan('identity', ['service_app.bootstrap_operator'])

    def test_existing_state_must_be_private(self):
        self.walk.path.write_text('{}')
        self.walk.path.chmod(0o644)
        with self.assertRaisesRegex(ValueError, 'private'):
            module.Walkthrough('http://example.test', 'native', self.run)

    def test_authoritative_live_poll_is_bounded(self):
        with patch.object(self.walk, 'call', side_effect=[
                {'status': 'scheduled'}, {'status': 'live'}]) as call, \
                patch.object(module.time, 'sleep') as sleep:
            self.walk.wait_for_live('auction-reference')
        self.assertEqual(call.call_count, 2)
        sleep.assert_called_once_with(1)
        with patch.object(self.walk, 'call', return_value={'status': 'scheduled'}) as call, \
                patch.object(module.time, 'sleep') as sleep:
            with self.assertRaisesRegex(RuntimeError, 'incomplete'):
                self.walk.wait_for_live('auction-reference')
        self.assertEqual(call.call_count, 10)
        self.assertEqual(sleep.call_count, 9)
        with patch.object(self.walk, 'call', return_value={'status': 'ended'}), \
                patch.object(module.time, 'sleep') as sleep:
            with self.assertRaisesRegex(RuntimeError, 'not live'):
                self.walk.wait_for_live('auction-reference')
        sleep.assert_not_called()

    def test_container_default(self):
        walk = module.Walkthrough('http://example.test', run_dir=self.run)
        self.assertEqual(walk.backend, 'container')


if __name__ == '__main__':
    unittest.main()


class ListingReviewWalkthroughTests(unittest.TestCase):
    setUp = NativeWalkthroughTests.setUp

    def test_private_proofs_precede_publication_and_businesses_publish(self):
        self.walk.state['accounts']['operator'] = {'account': {'id': 'test-reviewer'}}
        rows, calls = {}, []

        def call(service, method, route, actor=None, body=None, **kwargs):
            calls.append((service, method, route, actor, body))
            path = route.split('?')[0]
            if service == 'pricing':
                return {'id': 'test-quote', 'schedule_id': 'usd-v2'}
            if service == 'identity':
                if path.endswith('/challenges'):
                    return {'revision': 1, 'challenge_id': 'test-challenge', 'code': '123456'}
                if path.endswith('/submissions'):
                    assert actor == 'seller' and body['photo_base64']
                    return {'revision': 2}
                if path.endswith('/assignment'):
                    assert actor == 'operator' and body['reviewer_id'] == 'test-reviewer'
                    return {'revision': 3, 'assignment_revision': 1}
                assert actor == 'operator' and body['verdict'] == 'approved'
                return {'revision': 4}
            if path == '/v1/seller/listings':
                assert body['facts']['sale_mode'] in {'auction', 'fixed_price'}
                identifier = body['demo_key']
                rows[identifier] = dict(id=identifier, revision=1, status='draft', photo_ids=[], facts=body['facts'])
                return rows[identifier]
            identifier = path.split('/')[4]
            row = rows[identifier]
            if method == 'GET':
                return row
            if path.endswith('/media'):
                row['photo_ids'] = ['test-photo']
                return {'listing': row}
            if kwargs.get('expected') == (503,):
                return {'error': {'code': 'publication_review_pending'}}
            row['status'] = 'published'
            return row

        with patch.object(self.walk, 'login'), patch.object(self.walk, 'call', side_effect=call):
            self.walk.prepare_reviewed_stock()
        self.assertEqual(len(rows), 6)
        self.assertTrue(all(row['status'] == 'published' for row in rows.values()))
        self.assertEqual(sum(route.endswith('/decision') for _, _, route, _, _ in calls), 3)
        self.assertTrue(any(actor == 'brand' and '/publish?' in route for _, _, route, actor, _ in calls))
