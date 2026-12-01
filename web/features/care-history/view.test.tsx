import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { formatMoney } from '@beirut-time/ui/foundation';

const asked = vi.hoisted(() => ({ request: vi.fn(), locale: 'en' as 'en' | 'ar' }));
vi.mock('@/features/identity/session', () => ({ authenticatedRequest: asked.request, useSession: () => null, useSessionState: () => 'signed-out', signInHref: () => '' }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => asked.locale }));

import { ApiError } from '@/lib/api/client';
import { careHistoryRead, type FinishedJob } from './read';
import { FinishedCard } from './view';
import en from './en.json';
import ar from './ar.json';

const finished = (quote: string, checked: string) => ({ checked_at: checked, quote_id: quote, business_name: 'Hamra Watch House', parts: [{ reference: 'Crown seal', quantity: 1, disposition: 'installed' }] });
const quote = { lines: [{ id: 'a', label: 'Full service', mandatory: true }, { id: 'b', label: 'New strap', mandatory: false }, { id: 'c', label: 'Polish', mandatory: false }], warranty_terms: 'Twelve months on the movement.', currency: 'USD', decision: { selected_line_ids: ['a', 'c'], amounts: { payable_minor: 24000 } } };
const refused = (status: number) => new ApiError(status, 'x', 'x');
function answers(by: Record<string, unknown>) {
  asked.request.mockImplementation(async (url: string) => {
    const key = Object.keys(by).find(end => url.endsWith(end));
    const answer = key ? by[key] : refused(404);
    if (answer instanceof Error) throw answer;
    return answer;
  });
}
const read = () => careHistoryRead('me').ask(new AbortController().signal);
const orders = { items: [{ id: 'old', order_kind: 'service_job' }, { id: 'open', order_kind: 'service_job' }, { id: 'new', order_kind: 'customization_job' }, { id: 'bought', order_kind: 'sale' }] };
// Both care lists answer with every order here, so the page is also shown to keep each job once.
const listed = { '?order_kind=service_job': orders, '?order_kind=customization_job': orders };

describe('the customer service history', () => {
  beforeEach(() => { asked.request.mockReset(); asked.locale = 'en'; });

  it('lists only finished care jobs, newest first, with the accepted work and its warranty', async () => {
    answers({ ...listed, '/mine/old': { finished: finished('q1', '2026-10-01T08:00:00Z') }, '/mine/open': { finished: null },
      '/mine/new': { finished: finished('q2', '2026-11-01T08:00:00Z') }, '/repair-quotes/q1': quote, '/brand-quotes/q2': quote });
    const page = await read();
    expect(page.incomplete).toBe(false);
    expect(page.jobs.map(job => job.id)).toEqual(['new', 'old']);
    expect(page.jobs[0].agreement).toEqual({ work: ['Full service', 'Polish'], terms: 'Twelve months on the movement.', price: { minor: 24000, currency: 'USD' } });
    expect(asked.request.mock.calls.some(([url]) => String(url).endsWith('/mine/bought'))).toBe(false);
  });

  it('says the list may be incomplete when a job cannot be read, and keeps a job whose price cannot be read', async () => {
    answers({ ...listed, '/mine/old': { finished: finished('q1', '2026-10-01T08:00:00Z') }, '/mine/open': refused(503),
      '/mine/new': { finished: null }, '/repair-quotes/q1': refused(503) });
    const page = await read();
    expect(page.incomplete).toBe(true);
    expect(page.jobs.map(job => [job.id, job.agreement])).toEqual([['old', 'unreadable']]);
  });

  // On 2026-12-01 a finished personal job whose price was never recorded showed "could not be read right now"
  // with a Try again that could not help, because a missing price, a read error and no acceptance all read the same.
  it('tells a job with no recorded agreement apart from one whose agreement cannot be read', async () => {
    answers({ ...listed, '/mine/old': { finished: finished('q1', '2026-10-01T08:00:00Z') }, '/mine/open': { finished: finished('q3', '2026-09-01T08:00:00Z') },
      '/mine/new': { finished: finished('q2', '2026-11-01T08:00:00Z') }, '/repair-quotes/q1': { ...quote, decision: null }, '/brand-quotes/q3': refused(503) });
    const page = await read();
    expect(page.incomplete).toBe(false);
    // q2 is at neither desk, q1 was never accepted, and q3 could not be read.
    expect(page.jobs.map(job => [job.id, job.agreement])).toEqual([['new', 'none'], ['old', 'none'], ['open', 'unreadable']]);
  });

  // On 2026-12-01 the brand's sample job said "as agreed with the price:" and named no amount: the accepted amount
  // was never read from the quote. An acceptance whose amount cannot be read is not shown as agreed without one.
  it('reads the accepted amount, and treats an acceptance without a readable amount as unreadable', async () => {
    answers({ ...listed, '/mine/old': { finished: finished('q1', '2026-10-01T08:00:00Z') }, '/mine/open': { finished: finished('q3', '2026-09-01T08:00:00Z') },
      '/mine/new': { finished: finished('q2', '2026-11-01T08:00:00Z') }, '/repair-quotes/q1': { ...quote, decision: { selected_line_ids: ['a'] } },
      '/brand-quotes/q2': quote, '/repair-quotes/q3': { ...quote, currency: undefined } });
    const page = await read();
    expect(page.jobs.map(job => [job.id, job.agreement])).toEqual([
      ['new', { work: ['Full service', 'Polish'], terms: 'Twelve months on the movement.', price: { minor: 24000, currency: 'USD' } }],
      ['old', 'unreadable'], ['open', 'unreadable']]);
  });

  it('passes a refused account on to the page', async () => {
    answers({ ...listed, '/mine/old': refused(403), '/mine/open': refused(403), '/mine/new': refused(403) });
    await expect(read()).rejects.toMatchObject({ status: 403 });
  });

  it.each([['en', en], ['ar', ar]] as const)('shows the shop, parts and warranty in %s without any internal reference', (locale, words) => {
    asked.locale = locale;
    const job: FinishedJob = { id: '7d1c0a52-1111-4222-8333-444455556666', kind: 'service_job',
      finished: finished('9a2b0a52-1111-4222-8333-444455556666', '2026-10-01T08:00:00Z') as FinishedJob['finished'],
      agreement: { work: ['Full service'], terms: 'Twelve months on the movement.', price: { minor: 24000, currency: 'USD' } } };
    const html = renderToStaticMarkup(<FinishedCard job={job} onRetry={() => undefined}/>);
    for (const text of ['Hamra Watch House', 'Crown seal', 'Full service', 'Twelve months on the movement.', words.installed, words.warranty]) expect(html).toContain(text);
    expect(html).not.toContain('7d1c0a52');
    expect(html).not.toContain('9a2b0a52');
  });

  it.each([['en', en, '240.00 USD'], ['ar', ar, '٢٤٠٫٠٠ USD']] as const)('names the agreed amount in %s wherever it says "as agreed with the price"', (locale, words, amount) => {
    asked.locale = locale;
    expect(formatMoney(24000, 'USD', locale)).toBe(amount);
    const card = (shop: string | null) => renderToStaticMarkup(<FinishedCard onRetry={() => undefined} job={{ id: 'j', kind: 'customization_job',
      finished: { ...finished('q', '2026-10-01T08:00:00Z'), business_name: shop } as FinishedJob['finished'],
      agreement: { work: ['Personalised dial'], terms: 'The fitted dial, 24 months from the watch coming back', price: { minor: 24000, currency: 'USD' } } }}/>);
    for (const html of [card('Atelier Arz'), card(null)]) {
      expect(html).toContain(amount);
      // Never an empty "price:" with nothing after it.
      expect(html).not.toMatch(/(price|السعر):\s*<\/p>/);
    }
    expect(words.givenBy).toContain('{price}');
    expect(words.givenByShop).toContain('{price}');
  });

  it.each([['en', en], ['ar', ar]] as const)('offers Try again in %s only when the agreed work could not be read', (locale, words) => {
    asked.locale = locale;
    const card = (agreement: FinishedJob['agreement']) => renderToStaticMarkup(<FinishedCard onRetry={() => undefined} job={{ id: 'j', kind: 'customization_job',
      finished: finished('q', '2026-10-01T08:00:00Z') as FinishedJob['finished'], agreement }}/>);
    const none = card('none'), unreadable = card('unreadable');
    expect(words.agreementNone).toBeTruthy();
    expect(none).toContain(words.agreementNone);
    expect(none).not.toContain(words.agreementUnavailable);
    expect(none).not.toContain(words.retry);
    expect(none).not.toContain('data-kind="error"');
    expect(unreadable).toContain(words.agreementUnavailable);
    expect(unreadable).toContain(words.retry);
    expect(unreadable).not.toContain(words.agreementNone);
  });
});
