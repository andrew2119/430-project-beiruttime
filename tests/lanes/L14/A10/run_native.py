"""Run the native auction proof and write a redacted scenario summary."""
import argparse
import asyncio
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import time
from tempfile import NamedTemporaryFile
from uuid import UUID

import httpx

from contract import CASES, Dataset, EXPECTED, INVARIANTS, VERSION
from diagnostics import MissingCapability, failure_fields, leading_failure
from harness import summary
from native_provider import NativeProvider, Replica, ROOT, private_json
from revalidation import (REVALIDATION_VERSION, check_retained, empty_rows, error_reason,
                          private_write, require_walkthrough_lease, retain_bindings)

# Revocation consumes one prepared session after the other scenarios use it.
SCENARIOS = ('viewers', 'bidders', 'notices',
             *(case for case in CASES if case != 'revoked_identity'), 'revoked_identity')
STOCK = ('viewers', 'bidders', *CASES)


def missing_inputs(inputs):
    def identifier(value):
        return isinstance(value, str) and UUID(value).int != 0

    if not isinstance(inputs, dict) or inputs.get('schema_version') != 1:
        return ['a10-input.schema_version:1']
    missing = []
    actors = inputs.get('actors')
    if not isinstance(actors, list) or len(actors) != 200:
        missing.append('200-actually-verified-buyers')
    try:
        emails = [actor['email'].strip().lower() for actor in [inputs['seller'], *actors]]
        if not all(emails) or len(set(emails)) != 201:
            raise ValueError()
        sessions = inputs['sessions']
        subjects = {UUID(sessions[email]['subject_id']) for email in emails}
        cookies = [sessions[email]['refresh_cookie'] for email in emails]
        if len(subjects) != 201 or any(not subject.int for subject in subjects):
            missing.append('201-distinct-current-subjects')
        if any(not isinstance(cookie, str) or not cookie for cookie in cookies) or len(set(cookies)) != 201:
            missing.append('201-current-unconsumed-refresh-sessions')
    except (KeyError, ValueError, TypeError, AttributeError):
        missing.append('prepared-sessions-by-normalized-email-with-subject-and-refresh-cookie')
    listings = inputs.get('listings', {})
    valid = []
    for name in STOCK:
        try:
            listing = listings[name]
            if identifier(listing):
                valid.append(UUID(listing))
                continue
        except (KeyError, TypeError, ValueError):
            pass
        missing.append('fresh-published-listing:' + name)
    if len(set(valid)) != len(valid):
        missing.append('distinct-fresh-published-listings')
    try:
        scope_actor = inputs['scope_actor_index']
        if not identifier(inputs['scope_organization_id']) or type(scope_actor) is not int or not 0 <= scope_actor < 200:
            raise ValueError()
    except (KeyError, ValueError):
        missing.append('current-buyer-represented-business-scope')
    return missing


def load_input(run_dir):
    try:
        value = private_json(run_dir / 'a10-input.json')
    except MissingCapability as error:
        return None, [str(error)]
    except (OSError, ValueError):
        return None, ['private-a10-input-required']
    return value, missing_inputs(value)


@contextmanager
def writer_lease(run_dir):
    # This file is never replaced or removed: contenders lock the same inode.
    fd = os.open(run_dir / 'a10-writer.lock', os.O_WRONLY | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as lease:
        try:
            fcntl.flock(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise MissingCapability('a10_dispatch_in_progress') from None
        yield


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def dispatch_inputs(run_dir):
    inputs, missing = load_input(run_dir)
    if missing:
        return inputs, missing
    series = inputs.get('stock_series')
    if not valid_series(series):
        return inputs, ['private-stock-series-required']
    if stock_is_claimed(run_dir, series):
        return inputs, ['fresh-stock-series-already-dispatched']
    if (run_dir / 'a10-sessions-in-use').exists():
        return inputs, ['a10-session-checkpoint-handoff-required']
    return inputs, []


def valid_series(series):
    try:
        return isinstance(series, str) and UUID(series).hex == series and series != '0' * 32
    except ValueError:
        return False


def stock_is_claimed(run_dir, series):
    if not valid_series(series):
        raise ValueError('Expected a nonzero UUID in hex form')
    # Recognize the old one-slot ledger during migration; new claims never
    # overwrite evidence that an earlier series was already dispatched.
    legacy = run_dir / 'a10-dispatched'
    return ((run_dir / 'a10-stock-claims' / series).exists()
            or (legacy.is_file() and legacy.read_text().strip() == series))


def claim_stock(run_dir, series):
    """Consume a validated series under the writer lease, before any child launch."""
    claims = run_dir / 'a10-stock-claims'
    claims.mkdir(mode=0o700, exist_ok=True)
    try:
        (claims / series).mkdir(mode=0o700)
    except FileExistsError:
        raise MissingCapability('fresh-stock-series-already-dispatched') from None
    sync_directory(claims)
    # Once the series is claimed, only the input file is authoritative for its
    # one-use cookies until the stage hands those exact checkpoints back.
    fd = os.open(run_dir / 'a10-sessions-in-use', os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    os.close(fd)
    sync_directory(run_dir)


def new_report():
    revision = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()
    return {'schema_version': VERSION, 'source': 'connected', 'source_revision': revision,
            'status': 'failed', 'scenarios': {}}


def missing_report(report, missing, error=None):
    report['missing_capabilities'] = missing
    for name in SCENARIOS:
        report['scenarios'].setdefault(name, {
            'state': 'failed', 'operation_ids': [], 'measured_seconds': 0,
            'source_revision': report['source_revision'], 'missing_capability': missing[0],
            **failure_fields(error if error is not None else MissingCapability(missing[0]))})


async def execute(run_dir):
    report = new_report()
    try:
        with writer_lease(run_dir):
            inputs, missing = dispatch_inputs(run_dir)
            if not missing:
                try:
                    claim_stock(run_dir, inputs['stock_series'])
                except MissingCapability as error:
                    missing = [str(error)]
                except OSError:
                    missing = ['a10_stock_claim_unavailable']
            if missing:
                missing_report(report, missing)
                return write_report(run_dir, report)
            return await run_claimed(run_dir, inputs, report)
    except MissingCapability as error:
        missing_report(report, [str(error)])
        # Do not overwrite the active writer's summary with a competing attempt.
        return write_report(run_dir, report, filename='dispatch-refusal.json')


async def run_claimed(run_dir, inputs, report):
    revision = report['source_revision']
    provider = replica = None
    setup_failure = None
    setup_error = None
    interrupted = False
    try:
        replica = Replica(run_dir)
        await replica.start()
        async with httpx.AsyncClient(trust_env=False, follow_redirects=False,
                                     limits=httpx.Limits(max_connections=250)) as client:
            provider = NativeProvider(run_dir, inputs, replica, client)
            await asyncio.wait_for(provider.prepare(), 4500)
            for name in SCENARIOS:
                started = time.monotonic()
                offset = len(provider.operations)
                row = {'state': 'failed', 'operation_ids': [], 'measured_seconds': 0,
                       'source_revision': revision}
                try:
                    dataset = Dataset()
                    if name in ('viewers', 'bidders', 'notices'):
                        limit = {'viewers': 60, 'bidders': 310, 'notices': 5}[name]
                        rows = await asyncio.wait_for(provider.run_load(name, dataset), limit)
                        count, replicas, target = {'viewers': (50, 2, 2000),
                                                  'bidders': (200, 1, None),
                                                  'notices': (200, 1, 30000)}[name]
                        measured = summary(rows, count, replicas, target)
                        row['measurements'] = measured
                        if name == 'viewers':
                            row['observation'] = 'read_visibility_only'
                            row['participant_failures'] = dict(provider.viewer_failures)
                        if name == 'notices':
                            row['participant_failures'] = dict(provider.notice_failures)
                        if name == 'bidders':
                            row['business_denials'] = dict(provider.denials)
                            row['participant_failures'] = dict(provider.failures)
                            row['acknowledging_writers'] = {
                                result['operation_id']: {
                                    'replica': provider.acknowledged_processes[key][0],
                                    'generation': provider.acknowledged_processes[key][1]}
                                for _, key, result in provider.acknowledged}
                        if measured['errors'] or measured['target_met'] is False:
                            leading = leading_failure(provider.load_errors[name])
                            if leading is not None:
                                raise leading
                            raise AssertionError('Load errors or measurement target missed')
                    else:
                        limit = {'worker_restart_acknowledged_bids': 1600,
                                 'outbox_replay_duplicate_notice': 185,
                                 'one_winner_allocation_restart': 185,
                                 'private_maximum_redaction': 180}.get(name, 60)
                        result = await asyncio.wait_for(provider.exercise(name, dataset), limit)
                        assert result.state == EXPECTED.get(name, 'succeeded')
                        assert set(INVARIANTS.get(name, ())) <= set(result.invariants)
                        row['invariants'] = list(result.invariants)
                    row['state'] = 'passed'
                except Exception as error:
                    if isinstance(error, MissingCapability):
                        reason = str(error)
                        row['missing_capability'] = (reason if re.fullmatch(r'[a-z0-9_.:-]{1,160}', reason)
                                                     else 'request_or_durable_assertion:' + name)
                    elif isinstance(error, TimeoutError):
                        row['missing_capability'] = 'scenario_deadline:' + name
                    else:
                        row['missing_capability'] = 'request_or_durable_assertion:' + name
                    row.update(failure_fields(error))
                row['operation_ids'] = sorted(set(
                    [result['operation_id'] for _, _, result in provider.acknowledged]
                    if name == 'notices' else provider.operations[offset:]))
                row['measured_seconds'] = time.monotonic() - started
                report['scenarios'][name] = row
    except asyncio.CancelledError:
        interrupted = True
        raise
    except MissingCapability as error:
        setup_error = error
        setup_failure = str(error)
    except Exception as error:
        setup_error = error
        setup_failure = 'native_configuration_or_authorized_scenario_stock'
    finally:
        if replica is not None:
            try:
                await replica.stop()
            except MissingCapability as error:
                if setup_failure is None:
                    setup_error = error
                    setup_failure = str(error)
        if interrupted:
            missing_report(report, ['a10_connected_interrupted', *([setup_failure] if setup_failure else [])])
            write_report(run_dir, report)
    if setup_failure:
        missing_report(report, [setup_failure], setup_error)
    if not setup_failure and all(report['scenarios'].get(name, {}).get('state') == 'passed' for name in SCENARIOS):
        try:
            report['revalidation_bindings_digest'] = retain_bindings(run_dir, provider, revision)
        except OSError:
            missing_report(report, ['a10_revalidation_bindings_unavailable'])
        except (KeyError, ValueError, TypeError, AttributeError):
            missing_report(report, ['a10_complete_revalidation_bindings_required'])
        else:
            report['status'] = 'passed'
    return write_report(run_dir, report)


def write_report(run_dir, report, *, filename='summary.json'):
    destination = run_dir / 'scenarios/a10'
    destination.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode='w', dir=destination, delete=False) as stream:
        temporary = Path(stream.name)
        try:
            json.dump(report, stream, indent=2)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
            temporary.replace(destination / filename)
        finally:
            temporary.unlink(missing_ok=True)
    return 0 if report['status'] == 'passed' else 1


def check_inputs(run_dir):
    try:
        with writer_lease(run_dir):
            _, missing = dispatch_inputs(run_dir)
            if not missing:
                return 0
            report = new_report()
            missing_report(report, missing)
            return write_report(run_dir, report)
    except MissingCapability as error:
        report = new_report()
        missing_report(report, [str(error)])
        return write_report(run_dir, report, filename='dispatch-refusal.json')


async def revalidate(run_dir, args):
    if not all(valid_series(value) for value in (args.stock_series, args.revalidation_id, args.attempt_id)):
        return 1
    if not (re.fullmatch(r'[a-f0-9]{64}', args.initial_report_digest)
            and re.fullmatch(r'[a-zA-Z0-9_.:-]{1,160}', args.source_revision)):
        return 1
    try:
        require_walkthrough_lease(run_dir)
        with writer_lease(run_dir):
            binding = {'source_revision': args.source_revision, 'owner_revision': new_report()['source_revision'],
                       'stock_series': args.stock_series, 'initial_report_digest': args.initial_report_digest,
                       'revalidation_id': args.revalidation_id}
            folder = run_dir / 'scenarios/a10/revalidation' / args.revalidation_id
            folder.mkdir(mode=0o700, parents=True, exist_ok=True)
            path = folder / (args.attempt_id + '.json')
            if path.exists() or path.is_symlink():
                return 1
            result = {'schema_version': REVALIDATION_VERSION, 'source': 'connected', **binding,
                      'attempt_id': args.attempt_id, 'status': 'failed', 'retry_at': None,
                      'cursor': {'next': 0, 'total': 0}, 'rows': empty_rows()}
            try:
                status = await check_retained(run_dir, binding, result)
            except asyncio.CancelledError:
                status = 124
                result['failure'] = {'reason': 'a10_revalidation_interrupted',
                                     **failure_fields(MissingCapability())}
            except Exception as error:
                status = 1
                result['failure'] = {'reason': error_reason(error), **failure_fields(error)}
            private_write(path, result)
            # Persist new result-directory entries as well as the report itself.
            sync_directory(folder.parent)
            sync_directory(folder.parent.parent)
            return status
    except (MissingCapability, OSError, subprocess.SubprocessError):
        return 1


async def cli_execute(run_dir, args=None):
    loop = asyncio.get_running_loop()
    task = asyncio.current_task()
    loop.add_signal_handler(signal.SIGTERM, task.cancel)
    try:
        return await (revalidate(run_dir, args) if args is not None else execute(run_dir))
    except asyncio.CancelledError:
        return 124
    finally:
        loop.remove_signal_handler(signal.SIGTERM)


def main():
    parser = argparse.ArgumentParser(description='Beirut Time native auction proof')
    parser.add_argument('--run-dir', required=True, type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--check-inputs', action='store_true')
    mode.add_argument('--revalidate', action='store_true')
    for option in ('stock-series', 'source-revision', 'initial-report-digest', 'revalidation-id', 'attempt-id'):
        parser.add_argument('--' + option)
    args = parser.parse_args()
    fields = (args.stock_series, args.source_revision, args.initial_report_digest, args.revalidation_id, args.attempt_id)
    if (args.revalidate and not all(fields)) or (not args.revalidate and any(field is not None for field in fields)):
        parser.error('Revalidation requires series, source, report digest, cycle and attempt')
    run_dir = args.run_dir.resolve()
    if args.check_inputs:
        return check_inputs(run_dir)
    return asyncio.run(cli_execute(run_dir, args if args.revalidate else None))


if __name__ == '__main__':
    raise SystemExit(main())
