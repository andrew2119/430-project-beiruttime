"""Fresh, explicitly synthetic course walkthrough against real composed services.

Run accounts, bootstrap the registered operator with Identity's local CLI, then
run onboard and publication. No SQL grants, request stubs or fabricated outcomes.
Local session evidence is ignored and mode 0600; public evidence omits credentials.
"""
import argparse
import base64
import time
from copy import deepcopy
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import subprocess
import shutil
import sys
import tempfile
import threading
from uuid import uuid4
from urllib.parse import urlencode

import httpx

ROOT = Path(__file__).resolve().parents[3]
STATE = ROOT / 'artifacts/accept'
PASSWORD = 'Course-demo-passphrase!'
ACCOUNTS = ['operator', 'seller', 'dealer', 'brand', 'colleague', 'buyer-a', 'buyer-b']
PUBLICATION_READ_BUDGET = 15
PUBLICATION_READ_INTERVAL = 1


class UnexpectedResponse(AssertionError):
    def __init__(self, service, method, route, response):
        super().__init__((service, method, route.split('?')[0], response.status_code))
        self.status = response.status_code
        self.code = None
        if self.status == 503:
            try:
                self.code = response.json().get('error', {}).get('code')
            except (ValueError, AttributeError):
                pass


class Walkthrough:
    def __init__(self, origin, backend='container', run_dir=None):
        if backend == 'native' and run_dir is None:
            raise ValueError('Native execution requires --run-dir')
        self.backend = backend
        self.run_dir = Path(run_dir).resolve() if run_dir else STATE
        self.run_dir.mkdir(parents=True, exist_ok=True)
        self.origin = origin.rstrip('/')
        self.path = self.run_dir / 'walkthrough.local.json'
        if self.path.exists() and self.path.stat().st_mode & 0o077:
            raise ValueError('Walkthrough state must be private (0600)')
        self.state = json.loads(self.path.read_text()) if self.path.exists() else {}
        self.resumed_account_ids = {
            name: session.get('account', {}).get('id')
            for name, session in self.state.get('accounts', {}).items()
        }
        self.evidence = []
        self.phase = None
        self.reconciling = False
        self.journal_lock = threading.RLock()
        self.client = httpx.Client(base_url=self.origin, headers={'Origin':self.origin}, timeout=30)

    def save(self):
        descriptor, temporary = tempfile.mkstemp(dir=self.run_dir)
        try:
            with os.fdopen(descriptor, 'w') as stream:
                json.dump(self.state, stream, indent=2)
            os.replace(temporary, self.path)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)

    def native_plan(self, service, arguments, extra=None):
        """Consume native-v1.json: {schema_version: 1, services: {name: {env}}}.

        The private 0600 file supplies owning runtime settings and provider URLs.
        Versioned packages must be prepared at run-dir/domain-contracts beforehand.
        No provisioning or service lifecycle operation is performed here.
        """
        config_path = self.run_dir / 'native-v1.json'
        if config_path.stat().st_mode & 0o077:
            raise ValueError('Native configuration must be private (0600)')
        config = json.loads(config_path.read_text())
        if config.get('schema_version') != 1:
            raise ValueError('Unsupported native configuration')
        configured = config['services'][service]['env']
        if not isinstance(configured, dict) or not all(
            isinstance(key, str) and isinstance(value, str)
            for key, value in configured.items()
        ):
            raise ValueError('Native environment must contain string settings')
        contracts = self.run_dir / 'domain-contracts'
        if not (contracts / 'bt_contracts').is_dir():
            raise ValueError('Prepared versioned contracts are required')
        source = ROOT / 'services' / service
        paths = [source, source / 'runtime', contracts]
        paths += [ROOT / 'packages' / name / 'src'
                  for name in ('runtime', 'contracts-core', 'bulkheads', 'events')]
        env = {key: os.environ[key] for key in ('PATH', 'LANG') if key in os.environ}
        env.update(configured)
        env.update(extra or {})
        env.update({
            'PYTHONPATH': os.pathsep.join(map(str, paths)),
            'PYTHONDONTWRITEBYTECODE': '1',
            'BT_MODULES_PATH': str(source / 'modules'),
            'BT_SERVICE_NAME': service,
            'TMPDIR': str(self.run_dir),
        })
        return [sys.executable, '-m', *arguments], env

    def execute(self, command, env):
        try:
            result = subprocess.run(command, cwd=self.run_dir, env=env,
                                    capture_output=True, text=True, timeout=120)
        except subprocess.TimeoutExpired:
            self.evidence.append({'transport': self.backend, 'status': 'timeout'})
            raise RuntimeError('Local command timed out; connected proof incomplete') from None
        self.evidence.append({'transport': self.backend, 'status': result.returncode})
        if result.returncode:
            raise RuntimeError('Local command failed; private diagnostic review required')

    def bootstrap(self):
        if self.backend != 'native':
            raise ValueError('Bootstrap requires native execution')
        def fresh_authority():
            self.login('operator', fresh=True)
            return 'identity.businesses.manage' in self.state['accounts']['operator']['principal']['permissions']

        # Current authority reconciles a committed command even without a checkpoint.
        if fresh_authority():
            self.state['operator_bootstrapped'] = True
            self.state.pop('operator_bootstrap_pending', None)
            self.save()
            return
        if self.state.get('operator_bootstrap_pending') or self.state.get('operator_bootstrapped'):
            raise RuntimeError('Operator authority unresolved; connected proof incomplete')
        command, env = self.native_plan('identity', [
            'service_app.bootstrap_operator', '--email', 'operator.s1@example.test',
            '--reason', 'Authorize initial synthetic demonstration operator'])
        self.state['operator_bootstrap_pending'] = True
        self.save()
        self.execute(command, env)
        if not fresh_authority():
            raise RuntimeError('Operator authority unresolved; connected proof incomplete')
        self.state['operator_bootstrapped'] = True
        self.state.pop('operator_bootstrap_pending', None)
        self.save()

    def run_phase(self, phase):
        """Resume the private call journal; completed phases are checkpoints only.

        Mutation receipts reconcile an interrupted sequence; reads always reach
        current services. Completed phases require current reads or remain
        incomplete. Pending calls retain their exact payload and operation key.
        Use one walkthrough process per run directory.
        """
        self.reconciling = phase in self.state.get('completed_phases', [])
        self.phase = phase
        try:
            if self.reconciling and phase != 'bootstrap':
                for name in list(self.state.get('accounts', {})):
                    self.login(name, fresh=True)
            if self.reconciling and phase == 'contacts':
                for name in ['seller', 'dealer', 'brand', 'buyer-a', 'buyer-b']:
                    contact = self.call('identity', 'GET', '/v1/contacts', name)
                    if not contact['email_verified']:
                        raise RuntimeError('Current contact unverified; connected proof incomplete')
            elif self.reconciling and phase not in ('accounts', 'bootstrap', 'publication'):
                self.reconcile_phase(phase)
            else:
                getattr(self, phase)()
            if not self.reconciling:
                self.state.setdefault('completed_phases', []).append(phase)
            self.save()
        finally:
            self.phase = None
            self.reconciling = False

    def reconcile_phase(self, phase):
        """Read current prerequisites without replaying completed mutations."""
        if phase == 'onboard':
            operator = self.state['accounts']['operator']
            assert 'identity.businesses.manage' in operator['principal']['permissions']
            required = {'business.stock.write', 'business.jobs.write',
                        'business.records.read', 'business.staff.manage'}
            for kind in ('dealer', 'brand'):
                identifier = self.state['businesses'][kind]['id']
                business = self.call('identity', 'GET', '/v1/businesses/' + identifier)
                assert business['state'] == 'active' and business['kind'] == kind
                members = self.call('identity', 'GET',
                                    '/v1/businesses/' + identifier + '/memberships', 'operator')
                for name in [kind] + (['colleague'] if kind == 'dealer' else []):
                    subject = self.state['accounts'][name]['account']['id']
                    member = next(row for row in members['items'] if row['subject_id'] == subject)
                    assert member['state'] == 'active' and required <= set(member['capabilities'])
            application = self.call('identity', 'GET', '/v1/private-seller/applications/me', 'seller')['application']
            assert application['id'] == self.state['application']['id']
            assert application['status'] == 'approved'
        elif phase in ('auctions', 'bids'):
            for auction in self.state['auctions'].values():
                identifier = auction.get('auction_id') or auction.get('resource_id') or auction['auction']['id']
                current = self.call('auction', 'GET', '/v1/auctions/' + identifier)
                assert current['status'] in ('scheduled', 'live', 'ended')
            if phase == 'bids':
                proof = self.state['bid_proof']
                current = self.call('auction', 'GET', '/v1/auctions/' + proof['auction_id'])
                assert current['current_minor'] == proof['results'][-1]['current_minor']
                history = self.call('auction', 'GET', '/v1/auctions/' + proof['auction_id'] + '/history')
                assert history == proof['history']
        elif phase == 'purchases':
            reservation = self.state['reservation']
            current = self.call('orders', 'GET', '/v1/orders/' + reservation['resource_id'], reservation['winner'])['order']
            assert current['state'] == 'awaiting_payment'
            assert current['quote_id'] == reservation['quote']['id']
            assert current['total_minor'] == reservation['quote']['payable_minor']
        elif phase == 'directory':
            public = self.call('service-operations', 'GET', '/v1/directory/businesses')
            assert {row['organization_id'] for row in public['items']} == {
                row['id'] for row in self.state['businesses'].values()}
            current = self.call('service-operations', 'GET', '/v1/directory/choices/current', 'buyer-a')
            assert current['choice'] == self.state['service_choice']
        elif phase == 'request':
            raise RuntimeError('Current phase reconciliation unavailable; connected proof incomplete')
        else:
            raise ValueError('Unknown completed phase')

    def all(self):
        phases = ['accounts']
        if self.backend == 'native':
            phases.append('bootstrap')
        phases += ['onboard', 'contacts', 'publication', 'auctions', 'bids',
                   'purchases', 'directory', 'request']
        for phase in phases:
            self.run_phase(phase)
        print('First-sprint walkthrough only; financial and work acceptance remain unverified.')

    def journal_key(self, service, method, route, actor, operation):
        return json.dumps([self.phase, service, method, route.split('?')[0], actor, operation])

    def planned(self, operation, build):
        """Retain inputs taken from clocks or changing reads before issuing a command."""
        if not self.phase:
            return build()
        inputs = self.state.setdefault('planned_inputs', {})
        key = json.dumps([self.phase, operation])
        if key not in inputs:
            inputs[key] = build()
            self.save()
        return inputs[key]

    def legacy_entry(self, key, body, *, subject_fields=()):
        """Locate older receipts by subject, then let call validate the full request."""
        fields = json.loads(key)
        matches = []
        for old_key, entry in self.state.get('call_journal', {}).items():
            old_fields = json.loads(old_key)
            old_fields[3] = old_fields[3].split('?')[0]
            if old_fields[:5] != fields[:5]:
                continue
            old_operation = old_fields[5]
            if fields[0] == 'publication' and fields[3].split('?')[0].endswith('/publish'):
                if fields[5].rsplit(':', 1)[-1] != old_operation:
                    continue
                old_headers = {name.lower(): value for name, value in entry['headers'].items()}
                if str(old_headers.get('if-match')) != fields[5].split(':')[-2]:
                    continue
            elif not isinstance(old_operation, int) and old_operation != fields[5]:
                continue
            if all(entry['body'].get(field) == body[field] for field in subject_fields):
                matches.append((old_key, entry))
        if len(matches) > 1:
            raise RuntimeError('Ambiguous walkthrough journal request; reconciliation required')
        return matches[0] if matches else (None, None)

    @staticmethod
    def is_review_pending(entry):
        return (entry.get('status') == 503
                and entry.get('response', {}).get('error', {}).get('code') == 'publication_review_pending')

    def reconcile_rejected_legacy_publication(self, journal, entry, route, actor, body, headers, binding,
                                              *, review_probe=False):
        listing_path, _, selection = route.partition('?')
        listing_path = listing_path.removesuffix('/publish')
        listing_id = listing_path.rsplit('/', 1)[-1]
        old_body = entry['body']
        old_quote = old_body.get('fee_quote_id')
        if (self.reconciling or (entry['service'], entry['method'], entry['route']) != ('catalog', 'POST', route)
            or 'binding' in entry
            or (not self.is_review_pending(entry) if review_probe else 'response' in entry)
            or str(next((value for name, value in entry['headers'].items()
                         if name.lower() == 'if-match'), None)) != headers['if-match']
            or not old_quote or old_quote == body['fee_quote_id']
            or {**old_body, 'fee_quote_id': body['fee_quote_id']} != body):
            return False
        wrong_quote = next((quote for quote in journal.values()
                            if quote['service'] == 'pricing' and quote['route'] == '/v1/quotes'
                            and quote.get('response', {}).get('id') == old_quote
                            and quote['body']['subject_id'] != listing_id), None)
        if wrong_quote is None:
            return False
        if (not binding['account_id']
            or self.resumed_account_ids.get(actor) != binding['account_id']
            or wrong_quote['response'].get('owner_id') != binding['account_id']
            or binding['business'] != ('?' + selection if selection else '')):
            raise RuntimeError('Walkthrough journal request mismatch: original binding is unavailable')

        # Catalog freezes the listing in the same transaction that retains a
        # publication. A draft at the original revision has no retained attempt.
        current = self.legacy_publication_scope(listing_id, actor, binding)
        if review_probe and current['status'] == 'publication_pending':
            revision = headers['if-match']
            corrected_key = self.journal_key('catalog', 'POST', route, actor,
                                             f'publish:{listing_id}:{revision}:reviewed')
            corrected = journal.get(corrected_key)
            if (corrected is None or corrected.get('binding') != binding
                or (corrected['service'], corrected['method'], corrected['route']) != ('catalog', 'POST', route)
                or corrected['body'] != body or corrected['headers'] != headers
                or 'response' in corrected):
                raise RuntimeError('Walkthrough journal request mismatch: corrected publication is unavailable')
            self.verify_pending_request(current, listing_id, revision, body)
            return True
        if (current['id'] != listing_id or current['status'] != 'draft'
            or str(current['revision']) != headers['if-match']):
            raise RuntimeError('Walkthrough journal request mismatch: publication is not an unchanged draft')
        return True

    def has_legacy_review_probe(self, listing_id, revision, publication):
        journal = self.state.get('call_journal', {})
        route = f'/v1/seller/listings/{listing_id}/publish'
        semantic_key = self.journal_key('catalog', 'POST', route, 'seller',
                                        f'publish:{listing_id}:{revision}:unreviewed')
        if semantic_key in journal:
            return False
        key = self.journal_key('catalog', 'POST', route, 'seller', 'unreviewed')
        entry = journal.get(key)
        if entry is None:
            return False
        binding = {'account_id': self.actor_account_id('seller'), 'business': ''}
        # The eligibility denial is evidence for this listing and revision even
        # when the quote was wrong. A new probe could publish after approval.
        return self.reconcile_rejected_legacy_publication(
            journal, entry, route, 'seller', publication, {'if-match': str(revision)},
            binding, review_probe=True)

    @staticmethod
    def verify_pending_request(current, listing_id, base_revision, body):
        snapshot = current.get('fee_snapshot') or {}
        if (current.get('id') != listing_id
            or current.get('revision') != int(base_revision)
            or snapshot.get('id') != body['fee_quote_id']
            or current.get('rules_version') != body['rules_version']):
            raise RuntimeError('Walkthrough journal request mismatch: pending publication terms differ')

    @staticmethod
    def verify_published_request(current, listing_id, base_revision, body):
        snapshot = current.get('fee_snapshot') or {}
        if (current.get('id') != listing_id
            or current.get('revision') != int(base_revision) + 1
            or snapshot.get('id') != body['fee_quote_id']
            or current.get('rules_version') != body['rules_version']):
            raise RuntimeError('Walkthrough journal request mismatch: published terms differ')

    def actor_account_id(self, actor):
        return self.state.get('accounts', {}).get(actor, {}).get('account', {}).get('id')

    def read_bound_listing(self, route, actor, account_id, *, deadline=None):
        if not account_id or self.actor_account_id(actor) != account_id:
            raise RuntimeError('Walkthrough journal request mismatch: original binding is unavailable')
        current = self.call('catalog', 'GET', route, actor, required_account_id=account_id,
                            deadline=deadline)
        if self.actor_account_id(actor) != account_id:
            raise RuntimeError('Walkthrough journal request mismatch: account changed during renewal')
        return current

    def read_legacy_seller_stock(self, route, actor, binding):
        selection = binding['business']
        if actor == 'seller':
            expected = ''
        elif actor in ('dealer', 'brand'):
            organization = self.state.get('businesses', {}).get(actor, {}).get('id')
            expected = '?organization_id=' + organization if organization else None
        else:
            expected = None
        if not binding['account_id'] or expected is None or selection != expected:
            raise RuntimeError('Walkthrough journal request mismatch: original binding is unavailable')
        return self.read_bound_listing(route, actor, binding['account_id'])

    def legacy_publication_scope(self, listing_id, actor, binding):
        route = f'/v1/seller/listings/{listing_id}' + (binding['business'] or '')
        current = self.read_legacy_seller_stock(route, actor, binding)
        if current['id'] != listing_id:
            raise RuntimeError('Walkthrough journal request mismatch: listing identity changed')
        return current

    def validate_legacy_publication_binding(self, journal, entry, route, actor, binding, headers):
        if self.phase != 'publication':
            raise RuntimeError('Walkthrough journal request mismatch: original binding is unavailable')
        body = entry['body']
        if entry['service'] == 'pricing' and route == '/v1/quotes':
            # Pricing receipts name the account. Catalog's scoped read establishes
            # the listing's business and confirms the terms used by the quote.
            receipt = entry.get('response')
            if 'response' in entry:
                account_matches = (receipt and receipt.get('id')
                                   and receipt.get('owner_id') == binding['account_id']
                                   and all(receipt.get(field) == value for field, value in body.items()))
            else:
                # The old journal omitted the account on requests without receipts.
                account_matches = self.resumed_account_ids.get(actor) == binding['account_id']
            if not account_matches:
                raise RuntimeError('Walkthrough journal request mismatch: original binding is unavailable')
            current = self.legacy_publication_scope(body['subject_id'], actor, binding)
            if (current['revision'] != body['subject_revision']
                or any(current['facts'][field] != body[field] for field in ('price_minor', 'currency'))):
                raise RuntimeError('Walkthrough journal request mismatch: listing revision or economics changed')
            return None

        path, _, query = route.partition('?')
        if entry['service'] == 'catalog' and path == '/v1/seller/listings':
            if (binding['business'] != ('?' + query if query else '')
                or self.resumed_account_ids.get(actor) != binding['account_id']):
                raise RuntimeError('Walkthrough journal request mismatch: original binding is unavailable')
            owned = self.read_legacy_seller_stock(route, actor, binding)
            matches = [row for row in owned['items']
                       if row['is_demo'] and row['facts']['reference'] == body['demo_key']]
            receipt = entry.get('response')
            if (owned.get('next_cursor') or len(matches) > 1
                or (matches and matches[0]['facts'] != body['facts'])
                or (receipt and (not matches or matches[0]['id'] != receipt['id']))):
                raise RuntimeError('Cannot reconcile legacy listing creation with seller stock')
            return matches[0] if matches else None

        if (entry['service'] == 'identity' and not query and path.startswith('/v1/listing-reviews/')
            and self.resumed_account_ids.get(actor) == binding['account_id']):
            listing_id, _, action = path.removeprefix('/v1/listing-reviews/').partition('/')
            seller_id = self.state['accounts'].get('seller', {}).get('account', {}).get('id')
            seller_binding = {'account_id': seller_id, 'business': ''}
            current = self.legacy_publication_scope(listing_id, 'seller', seller_binding)
            pending_key = self.journal_key('catalog', 'POST', f'/v1/seller/listings/{listing_id}/publish',
                                           'seller', f'publish:{listing_id}:{current["revision"]}:unreviewed')
            pending = journal.get(pending_key, {})
            review_pending = pending.get('binding') == seller_binding and self.is_review_pending(pending)
            if not pending and current['status'] == 'draft':
                quote_key = self.journal_key('pricing', 'POST', '/v1/quotes', 'seller',
                                             f'publication-quote:{listing_id}:{current["revision"]}')
                quote = journal.get(quote_key, {})
                if quote.get('binding') == seller_binding and 'response' in quote:
                    receipt = quote['response']
                    review_pending = self.has_legacy_review_probe(
                        listing_id, current['revision'],
                        {'fee_quote_id': receipt['id'], 'rules_version': receipt['schedule_id']})
            if review_pending and current['status'] != 'published':
                if action in ('challenges', 'submissions') and actor == 'seller':
                    return None
                if action == 'assignment' and actor == 'operator' and body['reviewer_id'] == binding['account_id']:
                    return None
                if action == 'decision' and actor == 'operator':
                    assignment_key = self.journal_key('identity', 'POST', path.removesuffix('/decision') + '/assignment',
                                                      actor, 'assign-listing-review:' + listing_id)
                    assignment = journal.get(assignment_key, {})
                    if (assignment.get('binding') == binding
                        and assignment.get('body', {}).get('reviewer_id') == binding['account_id']
                        and assignment.get('response', {}).get('revision') == body['revision']
                        and assignment['response'].get('assignment_revision') == body['assignment_revision']):
                        return None

        if entry['service'] == 'catalog' and path.endswith('/publish'):
            listing_id = path.removesuffix('/publish').rsplit('/', 1)[-1]
            revision = headers.get('if-match')
            quote_key = self.journal_key('pricing', 'POST', '/v1/quotes', actor,
                                         f'publication-quote:{listing_id}:{revision}')
            quote = journal.get(quote_key, {})
            receipt = quote.get('response', {})
            if (binding['business'] == ('?' + query if query else '')
                and quote.get('binding') == binding and receipt.get('id') == body['fee_quote_id']
                and receipt.get('schedule_id') == body['rules_version']):
                current = self.legacy_publication_scope(listing_id, actor, binding)
                if current['status'] == 'published':
                    self.verify_published_request(current, listing_id, revision, body)
                    return current
                if str(current['revision']) == revision:
                    return current
        raise RuntimeError('Walkthrough journal request mismatch: original binding is unavailable')

    def call(self, service, method, route, actor=None, body=None, *, headers=None, expected=(200,201), content=None, operation=None, durable=True, business=None, recover_rejected_publication=False, required_account_id=None, deadline=None):
        # Authentication always obtains current credentials and is not replayed.
        authentication = service == 'identity' and route in (
            '/v1/accounts/login', '/v1/accounts/refresh', '/v1/accounts/reauthenticate')
        entry = None
        h = dict(headers or {})
        if self.phase and not authentication and durable and method.upper() not in ('GET', 'HEAD', 'OPTIONS'):
            if content is not None:
                raise ValueError('Binary calls require a separate durable upload contract')
            with self.journal_lock:
                if not operation:
                    raise ValueError('Durable commands require a semantic operation identity')
                key = self.journal_key(service, method, route, actor, operation)
                journal = self.state.setdefault('call_journal', {})
                entry = journal.get(key)
                old_key = None
                if entry is None:
                    path = route.split('?')[0]
                    subject_fields = ()
                    if path == '/v1/quotes':
                        subject_fields = ('subject_id', 'subject_revision', 'purpose')
                        if self.phase == 'bids':
                            subject_fields += ('price_minor',)
                    elif path == '/v1/seller/listings':
                        subject_fields = ('demo_key',)
                    elif self.phase == 'bids' and service == 'auction':
                        subject_fields = ('amount_minor',)
                    old_key, entry = self.legacy_entry(key, body, subject_fields=subject_fields)
                stable_headers = {
                    name.lower(): value for name, value in h.items()
                    if name.lower() not in ('authorization', 'cookie', 'idempotency-key')
                }
                stable_body = deepcopy(body)
                contact_challenge = service == 'identity' and route == '/v1/contacts/challenges'
                if contact_challenge and stable_body is not None:
                    stable_body.pop('proof', None)
                binding = {'account_id': self.actor_account_id(actor),
                           'business': business}
                if (old_key is not None and recover_rejected_publication
                    and self.reconcile_rejected_legacy_publication(journal, entry, route, actor,
                                                                   stable_body, stable_headers, binding)):
                    # Keep the rejected request intact and journal the corrected command under a new key.
                    old_key, entry = None, None
                if entry is None:
                    if self.reconciling:
                        raise RuntimeError('Unrecorded mutation during reconciliation; connected proof incomplete')
                    entry = {'service': service, 'method': method, 'route': route,
                             'body': stable_body, 'headers': stable_headers, 'binding': binding,
                             'operation_id': str(uuid4())}
                    journal[key] = entry
                    self.save()
                saved_headers = {
                    name.lower(): value for name, value in entry['headers'].items()
                    if name.lower() not in ('authorization', 'cookie', 'idempotency-key')
                }
                saved_body = entry['body']
                if contact_challenge and saved_body is not None:
                    saved_body = {name: value for name, value in saved_body.items() if name != 'proof'}
                if old_key is not None and actor and not binding['account_id']:
                    raise RuntimeError('Walkthrough journal request mismatch: original binding is unavailable')
                if ((entry['service'], entry['method'], entry['route']) != (service, method, route)
                    or json.dumps(saved_body, sort_keys=True) != json.dumps(stable_body, sort_keys=True)
                    or saved_headers != stable_headers):
                    raise RuntimeError('Walkthrough journal request mismatch; reconciliation required')
                current = None
                missing_binding = 'binding' not in entry
                if missing_binding:
                    if self.phase == 'publication':
                        if old_key is None:
                            raise RuntimeError('Walkthrough journal request mismatch: original binding is unavailable')
                        current = self.validate_legacy_publication_binding(journal, entry, route, actor,
                                                                           binding, stable_headers)
                    else:
                        selection = route.partition('?')[2]
                        if ((actor and (not binding['account_id']
                                        or self.resumed_account_ids.get(actor) != binding['account_id']))
                            or (business is not None and business != ('?' + selection if selection else ''))):
                            raise RuntimeError('Walkthrough journal request mismatch: original binding is unavailable')
                elif entry['binding'] != binding:
                    raise RuntimeError('Walkthrough journal request mismatch; reconciliation required')
                if (current is not None and service == 'catalog'
                    and route.split('?')[0] == '/v1/seller/listings'):
                    return current
                if old_key is not None or missing_binding or saved_body != entry['body']:
                    # Older review probes could retain a gateway failure as their 503 receipt.
                    if (service == 'catalog' and route.split('?')[0].endswith('/publish')
                        and entry.get('status') == 503
                        and entry['response'].get('error', {}).get('code') == 'unavailable'):
                        del entry['status'], entry['response']
                    entry.update(headers=stable_headers, body=stable_body, binding=binding)
                    if old_key is not None:
                        journal[key] = journal.pop(old_key)
                    self.save()
                if 'response' in entry:
                    assert entry['status'] in expected
                    return entry['response']
                if current is not None and current['status'] == 'published':
                    if 200 in expected:
                        return current
                    raise RuntimeError('Listing published before required review proof')
                h['Idempotency-Key'] = entry['operation_id']
                required_account_id = binding['account_id']
        h.setdefault('Idempotency-Key', str(uuid4()))
        if required_account_id is not None and self.actor_account_id(actor) != required_account_id:
            raise RuntimeError('Walkthrough journal request mismatch: original binding is unavailable')
        if actor:
            h['Authorization'] = 'Bearer ' + self.state['accounts'][actor]['access_token']
        def request():
            options = {}
            if deadline is not None:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise httpx.TimeoutException('Publication reconciliation deadline elapsed')
                options['timeout'] = remaining
            return self.client.request(method, f'/api/web/v1/{service}'+route,
                                       json=body, content=content, headers=h, **options)

        response = request()
        self.evidence.append({'service':service,'method':method,'route':route.split('?')[0],'status':response.status_code,'request_id':response.headers.get('x-request-id')})
        if response.status_code == 401 and actor:
            # Current authority can invalidate even an unexpired access token.
            self.client.cookies.clear()
            refresh_cookie = self.state['accounts'][actor].get('refresh_cookie')
            if refresh_cookie:
                self.client.cookies.set('bt_refresh', refresh_cookie)
                result = self.call('identity', 'POST', '/v1/accounts/refresh', deadline=deadline)
            else:
                result = self.call('identity', 'POST', '/v1/accounts/login',
                                   body={'email':actor+'.s1@example.test','password':PASSWORD},
                                   deadline=deadline)
            self.save_session(actor, result)
            h['Authorization'] = 'Bearer ' + result['access_token']
            response = request()
            self.evidence.append({'service':service,'method':method,'route':route.split('?')[0],'status':response.status_code,'request_id':response.headers.get('x-request-id')})
        if response.status_code not in expected:
            raise UnexpectedResponse(service, method, route, response)
        if response.status_code == 503 and service == 'catalog' and route.split('?')[0].endswith('/publish'):
            error = UnexpectedResponse(service, method, route, response)
            if error.code == 'unavailable':
                raise error
        result = response.json()
        if entry is not None:
            with self.journal_lock:
                entry.update(response=result, status=response.status_code)
                self.save()
        return result

    def save_session(self, name, result):
        account_id = self.actor_account_id(name)
        if account_id is not None and result.get('account', {}).get('id') != account_id:
            self.client.cookies.clear()
            raise RuntimeError('Walkthrough journal request mismatch: account changed during renewal')
        result['refresh_cookie'] = self.client.cookies.get('bt_refresh')
        self.state.setdefault('accounts', {})[name] = result
        self.save()
        return result

    def login(self, name, *, fresh=False):
        existing=self.state.get('accounts',{}).get(name)
        if fresh:
            self.client.cookies.clear()
        elif existing:
            payload=existing['access_token'].split('.')[1]
            expiry=json.loads(base64.urlsafe_b64decode(payload+'='*((-len(payload))%4)))['exp']
            # Client-side expiry is only a refresh hint; every service still
            # verifies the signature and fresh current Identity authority.
            if expiry > time.time()+30:
                return existing
            if existing.get('refresh_cookie'):
                self.client.cookies.clear()
                self.client.cookies.set('bt_refresh',existing['refresh_cookie'])
                result=self.call('identity','POST','/v1/accounts/refresh')
                return self.save_session(name, result)
        result = self.call('identity','POST','/v1/accounts/login',body={'email':name+'.s1@example.test','password':PASSWORD})
        return self.save_session(name, result)

    def accounts(self):
        for name in ACCOUNTS:
            if name not in self.state.get('accounts',{}):
                result = self.call('identity','POST','/v1/accounts/register',body={'email':name+'.s1@example.test','password':PASSWORD,'display_name':'Sample '+name.title()}, expected=(201,409), operation='register:' + name)
                if 'account' in result:
                    self.state.setdefault('accounts',{})[name] = result
                    self.save()
            self.login(name)

    def onboard(self):
        operator = self.login('operator')
        assert 'identity.businesses.manage' in operator['principal']['permissions'], 'Run Identity first-operator CLI first'
        self.state.setdefault('businesses',{})
        for kind in ['dealer','brand']:
            self.login(kind)
            if kind not in self.state['businesses']:
                business = self.call('identity','POST','/v1/businesses','operator',{
                    'legal_name':'Sample '+kind.title()+' Demonstration','public_name':'Sample '+kind.title(),
                    'kind':kind,'capabilities':['sales','servicing']+(['customization'] if kind=='brand' else []),
                    'assurance_reference':'SAMPLE-COURSE-ONBOARDING','reason':'Synthetic course business explicitly onboarded','sample':True}, operation='business:' + kind)
                self.state['businesses'][kind]=business
                self.save()
            business = self.state['businesses'][kind]
            for name in [kind]+(['colleague'] if kind=='dealer' else []):
                self.call('identity','POST','/v1/memberships','operator',{
                    'business_id':business['id'],'subject_id':self.state['accounts'][name]['account']['id'],
                    'capabilities':['business.stock.write','business.jobs.write','business.records.read','business.staff.manage'],
                    'qualifications':['Sample authorized course colleague'],'intervention_scope':'Synthetic demonstration records only',
                    'reason':'Authorize sample business colleague for course demonstration'}, operation='membership:' + kind + ':' + name)
            self.login(kind)
        self.login('seller')
        if 'application' not in self.state:
            application=self.call('identity','POST','/v1/private-seller/applications','seller',{
                'identity_name':'DEMO Sample Seller','contact':'seller.s1@example.test','payout_reference':'DEMO-SELLER-S1',
                'identity_evidence':'DEMO: synthetic identity reference only','possession_evidence':'DEMO: illustrative sample watch possession','expected_revision':0}, operation='private-seller-application')['application']
            self.state['application']=application
            self.save()
        if 'review' not in self.state:
            application=self.state['application']
            review=self.call('identity','POST','/v1/private-reviews','operator',{
                'application_id':application['id'],'reviewer_id':operator['account']['id'],'reason':'Review synthetic course private seller evidence'}, operation='review:' + application['id'])
            self.state['review']=review
            self.save()
        if 'verdict' not in self.state:
            self.state['verdict']=self.call('identity','POST','/v1/private-reviews/'+self.state['review']['id']+'/verdict','operator',{
                'revision':self.state['review']['revision'],'application_revision':self.state['application']['revision'],
                'state':'approved','reason':'Synthetic identity and possession reviewed; not physical watch authentication'},
                operation='private-seller-verdict:' + self.state['review']['id'])
            self.save()
        self.login('seller')
        print('Official sample dealer/brand, scoped colleagues and reviewed private seller ready.')

    def contacts(self):
        for name in ['seller','dealer','brand','buyer-a','buyer-b']:
            self.login(name)
            contact=self.call('identity','GET','/v1/contacts',name)
            if contact['email_verified']:
                continue
            email=name+'.s1@example.test'
            proof=self.call('identity','POST','/v1/accounts/reauthenticate',name,{'password':PASSWORD,'purpose':'contact-change','binding':'email:'+email},
                            operation=f'reauthenticate:{email}:{contact["revision"]}')
            challenge=self.call('identity','POST','/v1/contacts/challenges',name,{'channel':'email','recipient':email,'revision':contact['revision'],'proof':proof['proof']},
                                operation=f'contact-challenge:{email}:{contact["revision"]}')
            code=self.call('identity','GET','/v1/contacts/challenges/'+challenge['id']+'/sample-code',name)
            verified=self.call('identity','POST','/v1/contacts/challenges/'+challenge['id']+'/verify',name,{'code':code['code']},
                               operation='verify-contact:' + challenge['id'])
            assert verified['email_verified'] and verified['email_sample']
        print('Sample contact verification completed through password reauthentication and one-use codes.')

    def auctions(self):
        self.login('seller'); self.login('dealer')
        self.state.setdefault('auctions',{})
        for reference,name in [('DEMO-WATCH-01','seller'),('DEMO-WATCH-03','seller')]:
            if reference in self.state['auctions']:
                continue
            listing=next(row for row in self.state['listings'] if row['facts']['reference']==reference)
            org='?organization_id='+self.state['businesses']['dealer']['id'] if name=='dealer' else ''
            operation = 'auction:' + reference
            def schedule():
                key = self.journal_key('auction', 'POST', '/v1/auctions' + org, name, operation)
                stored = self.state.get('call_journal', {}).get(key) or self.legacy_entry(
                    key, {'listing_id': listing['id']}, subject_fields=('listing_id',))[1]
                if stored:
                    return {field: stored['body'][field] for field in ('starts_at', 'ends_at')}
                now = datetime.now(timezone.utc)
                start = timedelta(seconds=3) if reference == 'DEMO-WATCH-01' else timedelta(hours=1)
                return {'starts_at': (now + start).isoformat(),
                        'ends_at': (now + timedelta(hours=2)).isoformat()}
            timing = self.planned(operation, schedule)
            result=self.call('auction','POST','/v1/auctions'+org,name,{
                'listing_id':listing['id'],'currency':'USD','opening_minor':10000,
                'increment_bands':[{'from_minor':0,'step_minor':1000}],
                **timing}, operation=operation)
            assert result['status']=='succeeded',result
            self.state['auctions'][reference]=result
            self.save()
        print('Real private open and scheduled auctions created with Orders sale fences.')

    def quote(self, name, subject, revision, amount, purpose='bid', source='sample'):
        body={'subject_id':subject,'subject_revision':revision,'purpose':purpose,'source':source,'schedule_id':'usd-v2','currency':'USD','price_minor':amount}
        quote=self.call('pricing','POST','/v1/quotes',name,body,
                        operation=f'quote:{purpose}:{subject}:{revision}:{amount}')
        reviewed=self.call('pricing','POST','/v1/quotes/'+quote['id']+'/review',name,{**body,'quote_revision':quote['revision'],'payable_minor':quote['payable_minor']},
                           operation=f'review-quote:{quote["id"]}:{quote["revision"]}')
        assert reviewed['reviewed_at']
        return reviewed

    def wait_for_live(self, auction_id):
        for attempt in range(10):
            lot = self.call('auction', 'GET', '/v1/auctions/' + auction_id, durable=False)
            if lot['status'] == 'live':
                return
            if lot['status'] != 'scheduled':
                raise RuntimeError('Auction is not live')
            if attempt < 9:
                time.sleep(1)
        raise RuntimeError('Auction remains scheduled; connected proof incomplete')

    def bids(self):
        for name in ['buyer-a','buyer-b']:
            self.login(name)
        auction=self.state['auctions']['DEMO-WATCH-01']
        # The call journal resumes an interrupted competition with the same keys.
        # Equal-ceiling provider compatibility remains deferred to connected proof.
        auction_id=auction.get('auction_id') or auction.get('resource_id')
        if not auction_id:
            auction_id=auction['auction']['id']
        self.wait_for_live(auction_id)
        expected_prices=[10000,11000,12000,16000,20000,20000]
        steps=[('buyer-a','bids',10000),('buyer-b','bids',11000),('buyer-a','maximum',20000),('buyer-b','maximum',15000),('buyer-b','maximum',20000),('buyer-b','maximum',22000)]
        leaders=['buyer-a','buyer-b','buyer-a','buyer-a','buyer-b','buyer-b']
        results=[]
        participants=set()
        before_raise=self.state.get('bid_history_before_raise')
        def bid_operation(kind, amount):
            return f'bid:{auction_id}:{kind}:{amount}'

        def bid_entry(name, kind, amount):
            key = self.journal_key('auction', 'POST', f'/v1/auctions/{auction_id}/{kind}',
                                   name, bid_operation(kind, amount))
            return self.state.get('call_journal', {}).get(key) or self.legacy_entry(
                key, {'amount_minor': amount}, subject_fields=('amount_minor',))[1]

        def bid_revision(name, kind, amount):
            entry = bid_entry(name, kind, amount)
            if entry:
                return entry['body']['expected_revision']
            # A legacy run may have stopped after Pricing but before placing the bid.
            key = self.journal_key('pricing', 'POST', '/v1/quotes', name, '')
            _, entry = self.legacy_entry(key, {'subject_id': auction_id, 'price_minor': amount},
                                         subject_fields=('subject_id', 'price_minor'))
            if entry:
                return entry['body']['subject_revision']
            return self.call('auction', 'GET', '/v1/auctions/' + auction_id)['revision']

        furthest = max((index for index, step in enumerate(steps) if bid_entry(*step)), default=-1)
        for index,((name,kind,amount),price,leader) in enumerate(zip(steps,expected_prices,leaders)):
            if index==len(steps)-1 and before_raise is None:
                before_raise=self.call('auction','GET',f'/v1/auctions/{auction_id}/history')
                assert before_raise['has_more'] is False
                self.state['bid_history_before_raise'] = before_raise
                self.save()
            operation = bid_operation(kind, amount)
            revision = self.planned(f'{name}:{operation}', lambda: bid_revision(name, kind, amount))
            quote=self.quote(name,auction_id,revision,amount)
            result=self.call('auction','POST',f'/v1/auctions/{auction_id}/{kind}',name,
                             {'amount_minor':amount,'fee_quote_id':quote['id'],'expected_revision':revision},
                             operation=operation)
            assert result['status']=='succeeded',result
            participants.add(name)
            if index < furthest:
                continue
            current=self.call('auction','GET','/v1/auctions/'+auction_id)
            assert current['current_minor']==price,current
            participants.add(name)
            for buyer in participants:
                own=self.call('auction','GET','/v1/my-bids',buyer)
                entry=next(row for row in own['items'] if row['auction_id']==auction_id)
                assert entry['my_status']==('leading' if buyer==leader else 'outbid')
            results.append({'actor':name,'kind':kind,'current_minor':price,'revision':current['revision']})
        history=self.call('auction','GET',f'/v1/auctions/{auction_id}/history')
        assert history['has_more'] is False
        assert history['items']==before_raise['items'], 'Ceiling-only raise created a public bid'
        assert 'maximum_minor' not in json.dumps(history) and 'maxima' not in json.dumps(history)
        self.state['bid_proof']={'auction_id':auction_id,'results':results,'history':history}
        self.save()
        print('Manual and private maximum bidding passed: 100,110,120,160,200,200 USD; later equal cap leads, ceiling-only raise preserves public price.')

    def purchases(self):
        from concurrent.futures import ThreadPoolExecutor
        for name in ['buyer-a','buyer-b']:
            self.login(name)
        listing=next(row for row in self.state['listings'] if row['facts']['reference']=='DEMO-WATCH-02')
        quotes={name:self.quote(name,listing['id'],listing['revision'],listing['facts']['price_minor'],'purchase','listing') for name in ['buyer-a','buyer-b']}
        operation = 'reserve:' + listing['id']
        def reservation_revision():
            for name in quotes:
                key = self.journal_key('orders', 'POST', '/v1/reservations', name, operation)
                _, entry = self.legacy_entry(key, {})
                if entry:
                    return entry['body']['expected_revision']
            return self.call('orders', 'GET', '/v1/listings/' + listing['id'] + '/availability')['revision']
        revision = self.planned(operation, reservation_revision)
        def reserve(name):
            return name,self.call('orders','POST','/v1/reservations',name,{'watch_id':listing['physical_watch_id'],'quote_id':quotes[name]['id'],'expected_revision':revision}, operation=operation)
        with ThreadPoolExecutor(max_workers=2) as pool:
            results=list(pool.map(reserve,['buyer-a','buyer-b']))
        assert sorted(result['status'] for _,result in results)==['denied','succeeded'],results
        name,winner=next((name,result) for name,result in results if result['status']=='succeeded')
        # The order opens awaiting its payment notice; the payment clock starts only once that notice is delivered
        # (MONEY), so wait, bounded, for the real transition instead of assuming it.
        assert winner['order']['state'] in ('awaiting_notification','awaiting_payment'), winner['order']['state']
        deadline=time.monotonic()+60
        current=winner['order']
        while current['state']=='awaiting_notification' and time.monotonic()<deadline:
            time.sleep(0.5)
            current=self.call('orders','GET','/v1/orders/'+winner['resource_id'],name,durable=False)['order']
        winner={**winner,'order':current}
        assert winner['order']['quote_id']==quotes[name]['id'] and winner['order']['state']=='awaiting_payment', winner['order']['state']
        assert winner['order']['total_minor']==quotes[name]['payable_minor'] and winner['order']['payment_authority'] is False
        self.state['reservation']={'winner':name,**winner,'quote':quotes[name]}
        self.save()
        self.call('orders','GET','/v1/orders/'+winner['resource_id'],'buyer-b' if name=='buyer-a' else 'buyer-a',expected=(403,404))
        self.call('orders','POST','/v1/orders/'+winner['resource_id']+'/transitions',name,{'state':'paid','expected_revision':winner['order']['revision'],'reason':'Premature payment must be denied'},expected=(403,409,422),
                  operation='deny-payment:' + winner['resource_id'])
        print('Two real buyers raced: exactly one awaiting-payment reservation, retained exact quote, other buyer denied.')

    def directory(self):
        self.state.setdefault('directory',{})
        for kind in ['dealer','brand']:
            self.login(kind)
            org=self.state['businesses'][kind]['id']
            if kind not in self.state['directory']:
                profile=self.call('service-operations','PUT','/v1/directory/businesses/'+org,kind,{
                    'expected_revision':0,'capabilities':['maintenance','repair']+(['customization'] if kind=='brand' else []),
                    'contact':kind+'.s1@example.test','visit_en':'Sample visit by arrangement; no appointment booked',
                    'visit_ar':'زيارة تجريبية بالتنسيق، لم يتم حجز موعد','scope_en':'Sample official business service profile; no work authorized',
                    'scope_ar':'ملف خدمة تجريبي لمنشأة رسمية، لا عمل مصرح به','published':True}, operation='directory-profile:' + org)
                self.state['directory'][kind]=profile;self.save()
        public=self.call('service-operations','GET','/v1/directory/businesses')
        assert len(public['items'])==2,public
        self.login('buyer-a')
        operation = 'directory-choice:' + self.state['businesses']['dealer']['id']
        def choice_revision():
            key = self.journal_key('service-operations', 'POST', '/v1/directory/choices',
                                   'buyer-a', operation)
            _, entry = self.legacy_entry(key, {})
            if entry:
                return entry['body']['expected_revision']
            previous = self.call('service-operations','GET','/v1/directory/choices/current','buyer-a')
            choice = previous.get('choice')
            return choice['revision'] if choice else 0
        revision = self.planned(operation, choice_revision)
        selected=self.call('service-operations','POST','/v1/directory/choices','buyer-a',{
            'organization_id':self.state['businesses']['dealer']['id'],'capability':'maintenance','purpose':'servicing',
            'expected_revision':revision,'profile_revision':self.state['directory']['dealer']['revision']},
            operation=operation)
        self.state['service_choice']=selected;self.save()
        other=self.state['businesses']['brand']['id']
        self.call('service-operations','PUT','/v1/directory/businesses/'+other,'dealer',{
            'expected_revision':1,'capabilities':['maintenance'],'contact':'denied@example.test','visit_en':'Sample denial','visit_ar':'تجريبي',
            'scope_en':'Cross-business denial','scope_ar':'رفض وصول','published':True},expected=(403,),
            operation='deny-directory-profile:' + other)
        print('Real onboarded dealer and brand staff published scoped profiles; buyer chose servicing, cross-business write denied.')

    def request(self):
        self.login('buyer-a')
        if 'request_draft' not in self.state:
            result=self.call('catalog','POST','/v1/request-drafts','buyer-a',{'brand_id':self.state['businesses']['brand']['id'],
                'kind':'customization','watch_context':'owned_watch','watch_reference':'SAMPLE-COURSE-WATCH',
                'scope_intent':'Sample dial/color discussion, not approval','notes':'DEMO: private course request only','options':{}},
                operation='customization-request:' + self.state['businesses']['brand']['id'])
            assert result['status']=='succeeded',result
            self.state['request_draft']=result;self.save()
        result=self.state['request_draft']; print('DRAFT',json.dumps(result)[:1600])

    def read_demo_listing(self, selected, name, facts):
        route = '/v1/seller/listings' + selected
        body = {'facts': facts, 'demo_key': facts['reference']}
        operation = 'listing:' + facts['reference']
        created = self.call('catalog', 'POST', route, name, body,
                            operation=operation, business=selected)
        path = route.split('?')[0] + '/' + created['id']
        current = self.call('catalog', 'GET', path + selected, name,
                            required_account_id=self.actor_account_id(name))
        self.verify_resumed_publication(current, path, selected, name)
        return current

    def verify_resumed_publication(self, current, path, selected, actor):
        attempts = []
        for key, entry in self.state.get('call_journal', {}).items():
            phase, service, method, route, name, operation = json.loads(key)
            if (phase, service, method, route.split('?')[0]) == (
                'publication', 'catalog', 'POST', path + '/publish'
            ):
                attempts.append((name, str(operation), entry))

        semantic_stages = {operation.rsplit(':', 1)[-1] for _, operation, _ in attempts
                           if operation.startswith('publish:')}
        account_id = self.actor_account_id(actor)
        for name, operation, entry in attempts:
            if operation in semantic_stages:
                # A corrected semantic command supersedes a rejected legacy request.
                continue
            unknown = (entry.get('status') == 503
                       and entry.get('response', {}).get('error', {}).get('code') == 'unavailable')
            if 'response' in entry and not unknown:
                continue
            binding = entry.get('binding')
            if (not account_id or name != actor or entry['route'] != path + '/publish' + selected
                or (binding != {'account_id': account_id, 'business': selected} if binding is not None
                    else self.resumed_account_ids.get(actor) != account_id)):
                raise RuntimeError('Walkthrough journal request mismatch: original binding is unavailable')
            revision = next((value for header, value in entry['headers'].items()
                             if header.lower() == 'if-match'), None)
            if revision is None:
                raise RuntimeError('Walkthrough journal request mismatch: original revision is unavailable')
            listing_id = path.rsplit('/', 1)[-1]
            if current['status'] == 'published':
                if operation.rsplit(':', 1)[-1] != 'reviewed':
                    raise RuntimeError('Listing published before required review proof')
                self.verify_published_request(current, listing_id, revision, entry['body'])
            else:
                if current['id'] != listing_id:
                    raise RuntimeError('Walkthrough journal request mismatch: listing identity changed')
                if str(current['revision']) != str(revision):
                    raise RuntimeError('Walkthrough journal request mismatch: unresolved publication revision changed')
                if current['status'] == 'publication_pending':
                    self.verify_pending_request(current, listing_id, revision, entry['body'])

    def prepare_reviewed_stock(self):
        import struct
        import zlib
        def chunk(kind, data):
            return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
        photo = (b'\x89PNG\r\n\x1a\n'
                 + chunk(b'IHDR', struct.pack('>IIBBBBB', 32, 32, 8, 2, 0, 0, 0))
                 + chunk(b'IDAT', zlib.compress((b'\0' + b'\x80' * 96) * 32)) + chunk(b'IEND', b''))
        private_photo = base64.b64encode(photo).decode()
        fixtures = json.loads((ROOT / 'demo/listings.json').read_text())
        assets = {item['id']: item for item in json.loads((ROOT / 'demo/images-manifest.json').read_text())['assets']}
        self.login('operator')
        for item in fixtures['listings']:
            name = 'seller' if item['seller_type'] == 'private' else ('brand' if item['id'] == 'DEMO-WATCH-06' else 'dealer')
            selected = '?organization_id=' + self.state['businesses'][name]['id'] if name != 'seller' else ''
            facts = dict(brand=item['brand'], model=item['model'], reference=item['id'], year=2020,
                         condition=item['condition'], component_wear={'case': 'Synthetic condition'},
                         location=item['location'], included=[], no_documents=True, modified=False,
                         modifications=[], ownership_confirmed=True, sale_mode=item['sale_mode'].replace('-', '_'),
                         currency='USD', price_minor=item['price_minor'])
            row = self.read_demo_listing(selected, name, facts)
            if row['status'] == 'published':
                continue
            path = '/v1/seller/listings/' + row['id']
            if not row['photo_ids']:
                asset = assets[item['image_ids'][0]]
                content = (ROOT / 'web/public/demo/watches' / Path(asset['file']).name).read_bytes()
                # The gateway forwards query parameters but drops media-specific headers.
                media_route = path + '/media' + (selected + '&' if selected else '?') + urlencode({
                    'kind': 'public_photo', 'public_safe': 'true', 'demo_asset': asset['id']})
                row = self.call('catalog', 'POST', media_route, name,
                                headers={'If-Match': str(row['revision']), 'Content-Type': 'application/octet-stream'},
                                content=content, durable=False)['listing']
            subject = f'{row["id"]}:{row["revision"]}'
            quote = self.call('pricing', 'POST', '/v1/quotes', name,
                              dict(subject_id=row['id'], subject_revision=row['revision'], purpose='purchase',
                                   source='sample', schedule_id='usd-v2', price_minor=row['facts']['price_minor'], currency='USD'),
                              operation='publication-quote:' + subject, business=selected)
            publication = {'fee_quote_id': quote['id'], 'rules_version': quote['schedule_id']}
            headers = {'If-Match': str(row['revision'])}
            if name == 'seller':
                if not self.has_legacy_review_probe(row['id'], row['revision'], publication):
                    pending = self.publish_listing(path, selected, name, publication, headers, subject,
                                                   reviewed=False)
                    assert pending['error']['code'] == 'publication_review_pending'
                assert self.call('catalog', 'GET', path + selected, name)['status'] != 'published'
                review = '/v1/listing-reviews/' + row['id']
                challenge = self.call('identity', 'POST', review + '/challenges', name, {'revision': 0},
                                      operation='listing-review-challenge:' + row['id'])
                proof = self.call('identity', 'POST', review + '/submissions', name,
                                  {'revision': challenge['revision'], 'challenge_id': challenge['challenge_id'],
                                                'code': challenge['code'], 'photo_base64': private_photo},
                                  operation='listing-review-submission:' + challenge['challenge_id'])
                assigned = self.call('identity', 'POST', review + '/assignment', 'operator',
                                     {'revision': proof['revision'], 'reviewer_id': self.state['accounts']['operator']['account']['id']},
                                     operation='assign-listing-review:' + row['id'])
                self.call('identity', 'POST', review + '/decision', 'operator',
                          {'revision': assigned['revision'], 'assignment_revision': assigned['assignment_revision'],
                           'verdict': 'approved', 'reason': 'Synthetic private watch photo and code inspected'},
                          operation='decide-listing-review:' + row['id'])
            published = self.publish_listing(path, selected, name, publication, headers, subject)
            assert published['status'] == 'published'

    def reconcile_publication_read(self, route, actor, account_id):
        # Allow the Catalog gateway's 10-second cooldown to expire.
        deadline = time.monotonic() + PUBLICATION_READ_BUDGET
        while True:
            try:
                return self.read_bound_listing(route, actor, account_id, deadline=deadline)
            except (UnexpectedResponse, httpx.TimeoutException, httpx.NetworkError) as error:
                if isinstance(error, UnexpectedResponse) and (error.status, error.code) != (503, 'unavailable'):
                    raise
                remaining = deadline - time.monotonic()
                if remaining <= PUBLICATION_READ_INTERVAL:
                    raise
                time.sleep(PUBLICATION_READ_INTERVAL)

    def publish_listing(self, path, selected, name, body, headers, subject, *, reviewed=True):
        account_id = self.actor_account_id(name)
        stage = 'reviewed' if reviewed else 'unreviewed'
        headers = {**headers, 'Idempotency-Key': str(uuid4())}
        for attempt in range(2):
            try:
                return self.call('catalog', 'POST', path + '/publish' + selected, name,
                                 body, headers=headers, expected=(200, 201) if reviewed else (503,),
                                 operation=f'publish:{subject}:{stage}', business=selected,
                                 recover_rejected_publication=True)
            except UnexpectedResponse as error:
                if (error.status, error.code) != (503, 'unavailable'):
                    raise
                current = self.reconcile_publication_read(path + selected, name, account_id)
                listing_id = path.rsplit('/', 1)[-1]
                assert current['id'] == listing_id
                if current['status'] == 'published':
                    if reviewed:
                        self.verify_published_request(current, listing_id, headers['If-Match'], body)
                        return current
                    raise RuntimeError('Listing published before required review proof') from error
                if current['status'] == 'publication_pending':
                    self.verify_pending_request(current, listing_id, headers['If-Match'], body)
                if attempt == 1 or str(current['revision']) != headers['If-Match']:
                    raise

    def publication(self):
        for name in ['seller','dealer','brand']:
            self.login(name)
        if not self.reconciling:
            self.prepare_reviewed_stock()
        listings=[]
        for name in ['seller','dealer','brand']:
            org='?organization_id='+self.state['businesses'][name]['id'] if name!='seller' else ''
            listings.extend(item for item in self.call('catalog','GET','/v1/seller/listings'+org,name)['items'] if item['is_demo'])
        self.state['listings']=listings
        assert len(listings)==6 and all(item['status']=='published' for item in listings)
        discovery=self.call('catalog','GET','/v1/discovery/watches')
        assert discovery['items'] and all(item['demo'] for item in discovery['items'])
        self.save()
        print('Six labeled sample listings published; auctions enter browse after scheduling.')


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument('phase', choices=['all','accounts','onboard','publication','contacts','auctions','bids','purchases','directory','request'])
    parser.add_argument('--origin',default='http://127.0.0.1:3300')
    parser.add_argument('--backend', choices=['container', 'native'], default='container')
    parser.add_argument('--run-dir', type=Path)
    args=parser.parse_args()
    if args.backend == 'native' and args.run_dir is None:
        parser.error('--backend native requires --run-dir')
    walk=Walkthrough(args.origin, args.backend, args.run_dir)
    try:
        if args.phase == 'all':
            walk.all()
        else:
            walk.run_phase(args.phase)
    finally:
        try:
            (walk.run_dir/(args.phase+'-evidence.json')).write_text(json.dumps(walk.evidence,indent=2))
        finally:
            walk.client.close()


if __name__=='__main__':
    main()
