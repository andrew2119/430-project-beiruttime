import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';

const asked = vi.hoisted(() => ({ urls: [] as string[], missing: [] as string[] }));
vi.mock('@/features/identity/session', () => ({
  authenticatedRequest: vi.fn(async (url: string) => {
    asked.urls.push(url);
    if (asked.missing.some(desk => url.includes(`/${desk}/`))) throw new ApiError(404, 'not_found', 'Not found');
    return { lines: [{ id: 'line-1', label: 'Case back engraving' }] };
  }),
}));
import { agreedLinesRead } from './read';

const desks = () => asked.urls.map(url => url.split('/pricing/v1/')[1].split('/')[0]);
const read = (kind?: string) => agreedLinesRead('fp', 'shop-1', 'quote-1', kind).ask(new AbortController().signal);

describe('the agreed lines of a job quote', () => {
  beforeEach(() => { asked.urls = []; asked.missing = []; });
  it('go straight to the brand desk for a customization job, with no request to the repair desk', async () => {
    asked.missing = ['repair-quotes'];
    expect(await read('customization_job')).toEqual({ lines: [{ id: 'line-1', label: 'Case back engraving' }] });
    expect(desks()).toEqual(['brand-quotes']);
  });
  it('still read the repair desk for a service job', async () => {
    asked.missing = ['brand-quotes'];
    await read('service_job');
    expect(desks()).toEqual(['repair-quotes']);
  });
  it('ask the repair desk first, then the brand desk, when the job kind is not known', async () => {
    asked.missing = ['repair-quotes'];
    await read();
    expect(desks()).toEqual(['repair-quotes', 'brand-quotes']);
  });
});
