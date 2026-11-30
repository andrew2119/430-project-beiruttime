import { describe, expect, it, vi } from 'vitest';
import { retryFailed } from './retry';

const read = (isError:boolean) => ({isError, refetch:vi.fn(async () => undefined)});

describe('retryFailed', () => {
  it('asks again only for the answer that failed', async () => {
    const arrived = read(false), failed = read(true);
    await retryFailed(arrived, failed);
    expect(failed.refetch).toHaveBeenCalledTimes(1);
    expect(arrived.refetch).not.toHaveBeenCalled();
  });
  it('asks again for every read when no read failed', async () => {
    const first = read(false), second = read(false);
    await retryFailed(first, second);
    expect(first.refetch).toHaveBeenCalledTimes(1);
    expect(second.refetch).toHaveBeenCalledTimes(1);
  });
});
