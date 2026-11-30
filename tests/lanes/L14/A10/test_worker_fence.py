"""Original relay and close loops drain before the writer handoff."""
import asyncio
import json
import time

import pytest

from worker_fence import WORKERS, exclusive_workers, read_fence, wrap_worker


def test_expired_fence_does_not_hold_original_workers(tmp_path):
    (tmp_path / 'lease.json').write_text(json.dumps({'id': 'expired', 'expires': time.monotonic() - 1}))
    assert read_fence(tmp_path) is None


def test_fence_drains_before_acknowledgment_then_restores_on_failure(tmp_path):
    directory = tmp_path / 'a10-worker-fence'
    directory.mkdir(mode=0o700)

    async def scenario():
        shutdown = asyncio.Event()
        active = set()
        starts = []
        drained = asyncio.Event()
        allow_drain = asyncio.Event()

        def original(name):
            async def callback(app, stop):
                active.add(name)
                starts.append(name)
                await stop.wait()
                drained.set()
                await allow_drain.wait()
                active.remove(name)
            return callback

        tasks = [asyncio.create_task(wrap_worker(original(name), directory, name)(None, shutdown))
                 for name in WORKERS.values()]

        async def prove_handoff():
            with pytest.raises(ValueError, match='stop after handoff'):
                async with exclusive_workers(tmp_path):
                    assert not active
                    with pytest.raises(BlockingIOError):
                        async with exclusive_workers(tmp_path):
                            pytest.fail('Second lease was allowed')
                    raise ValueError('stop after handoff')

        try:
            async with asyncio.timeout(3):
                while not all(name in active for name in WORKERS.values()):
                    await asyncio.sleep(.01)
                proof = asyncio.create_task(prove_handoff())
                await drained.wait()
                assert not proof.done()
                assert not any((directory / name).exists() for name in WORKERS.values())
                allow_drain.set()
                await proof
                assert read_fence(directory) is None
                while not all(name in active for name in WORKERS.values()):
                    await asyncio.sleep(.01)
                assert sorted(starts) == sorted(list(WORKERS.values()) * 2)
        finally:
            shutdown.set()
            allow_drain.set()
            await asyncio.gather(*tasks)

    asyncio.run(scenario())
