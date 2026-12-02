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
const read = () => agreedLinesRead('fp', 'shop-1', 'quote-1').ask(new AbortController().signal);

// Every customization job that exists carries a repair-desk quote, so the repair desk is asked first for every job.
describe('the agreed lines of a job quote', () => {
  beforeEach(() => { asked.urls = []; asked.missing = []; });
  it('are read from the repair desk in one request when it answers, as for a customization job', async () => {
    asked.missing = ['brand-quotes'];
    expect(await read()).toEqual({ lines: [{ id: 'line-1', label: 'Case back engraving' }] });
    expect(desks()).toEqual(['repair-quotes']);
  });
  it('fall back to the brand desk only after the repair desk answers not found', async () => {
    asked.missing = ['repair-quotes'];
    expect(await read()).toEqual({ lines: [{ id: 'line-1', label: 'Case back engraving' }] });
    expect(desks()).toEqual(['repair-quotes', 'brand-quotes']);
  });
});
