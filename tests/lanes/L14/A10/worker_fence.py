"""Bounded handoff of the suite's original Auction background workers."""
import asyncio
from contextlib import asynccontextmanager
import fcntl
import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
import time
from uuid import uuid4

WORKERS = {'L05.a-rules:workers.py:relay': 'relay', 'L13.closing:workers.py:run': 'close'}
FENCE_SECONDS = 180


def read_fence(directory):
    try:
        lease = json.loads((directory / 'lease.json').read_text())
        if 0 < lease['expires'] - time.monotonic() <= FENCE_SECONDS:
            return lease['id']
    except (FileNotFoundError, ValueError, TypeError, KeyError):
        pass
    return None


def wrap_worker(worker, directory, name):
    async def supervised(app, shutdown):
        while not shutdown.is_set():
            lease = read_fence(directory)
            if lease is not None:
                # Acknowledge only after the original worker has exited its run loop.
                (directory / name).write_text(lease)
                await asyncio.sleep(.1)
                continue
            stop = asyncio.Event()
            async with asyncio.TaskGroup() as group:
                running = group.create_task(worker(app, stop))
                while not running.done():
                    if shutdown.is_set() or read_fence(directory) is not None:
                        stop.set()
                        break
                    await asyncio.sleep(.1)
            if not stop.is_set():
                return
    return supervised


def create_app():
    """The original process serves normal routes while its two run loops drain."""
    from bt_runtime.app import main
    from bt_runtime.supervisor import LoopSupervisor
    from service_app.main import create_app as auction_app

    directory = Path(os.environ['A10_ORIGINAL_WORKER_FENCE'])
    if not directory.is_absolute() or directory.stat().st_mode & 0o077:
        raise ValueError('A private worker fence directory is required')

    class FencedSupervisor(LoopSupervisor):
        def __init__(self, app, workers):
            if not WORKERS.keys() <= workers.keys():
                raise ValueError('Auction relay and close workers are required')
            super().__init__(app, {key: wrap_worker(worker, directory, WORKERS[key])
                                  if key in WORKERS else worker for key, worker in workers.items()})

    # Scoped to this process: only the long native run launches this factory.
    main.LoopSupervisor = FencedSupervisor
    return auction_app()


@asynccontextmanager
async def exclusive_workers(run_dir):
    directory = run_dir / 'a10-worker-fence'
    if not directory.is_dir() or directory.stat().st_mode & 0o077:
        raise TimeoutError('Original worker fence is unavailable')
    lease = directory / 'lease.json'
    with (directory / 'claim').open('a') as claim:
        fcntl.flock(claim.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        token = uuid4().hex
        expiry = time.monotonic() + FENCE_SECONDS
        with NamedTemporaryFile(mode='w', dir=directory, delete=False) as stream:
            pending = Path(stream.name)
            try:
                json.dump({'id': token, 'expires': expiry}, stream)
                stream.flush()
                pending.replace(lease)
            finally:
                pending.unlink(missing_ok=True)
        try:
            async with asyncio.timeout(25):
                while True:
                    try:
                        if all((directory / name).read_text() == token for name in WORKERS.values()):
                            break
                    except FileNotFoundError:
                        pass
                    await asyncio.sleep(.1)
            # Leave time for cleanup and fail before the original can resume claiming work.
            async with asyncio.timeout(max(0, expiry - time.monotonic() - 5)):
                yield
        finally:
            lease.unlink(missing_ok=True)
