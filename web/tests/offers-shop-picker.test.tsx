import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/features/pricing/quote-en.json';
import ar from '@/features/pricing/quote-ar.json';

/*
 * The shop picker on Offers, brand quotes, repair quotes and assessed quotes
 * used to tell shops apart by number only, and once by the start of their
 * reference. It shows each shop's public name, and never a reference.
 */
const FIRST = '3f9c1a7e-5b2d-4c68-9e10-7a4d2b8c6f15';
const SECOND = 'b82e6d40-19fa-4377-a5c3-0d9e51f2ab64';

const state = vi.hoisted(() => ({
  locale: 'en',
  organizations: [] as string[],
  names: undefined as Record<string, string> | undefined,
  read: null as { key: readonly unknown[] } | null,
}));
vi.mock('@/features/identity/session', () => ({
  useSession: () => ({ access_fingerprint: 'sample', principal: { organizations: state.organizations } }),
  useSessionState: () => 'ready', refreshSession: vi.fn(),
}));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => state.locale }));
vi.mock('@/shell/foundation/page', () => ({ HeaderTabs: () => null, PageBody: () => null, PageFrame: () => null, PageHeader: () => null }));
vi.mock('@/features/pricing/shared', () => ({ SignInWall: () => null }));
vi.mock('@/lib/page-speed/read', () => ({
  usePageRead: (read: { key: readonly unknown[] } | null) => { state.read = read; return { data: state.names }; },
}));
vi.mock('@/lib/api/client', async original => ({ ...await original<typeof import('@/lib/api/client')>(), request: vi.fn() }));
// Only the words a person reads are drawn, never a choice's value.
vi.mock('@beirut-time/ui/foundation', () => ({
  Button: () => null, RowSkeleton: () => null,
  Radio: ({ label }: { label: string }) => createElement('li', null, label),
  State: ({ body }: { body: string }) => createElement('p', null, body),
}));
import { request } from '@/lib/api/client';
import { ChosenCustomers, QuoteScope, fill, shopNamesRead } from '@/features/pricing/quote-shared';

function neverAReference(html: string) {
  for (const id of state.organizations) expect(html).not.toContain(id.slice(0, 8));
  return html;
}
function choices() {
  const html = neverAReference(renderToStaticMarkup(createElement(QuoteScope, { value: '', onChange: () => {} })));
  return [...html.matchAll(/<li>(.*?)<\/li>/g)].map(match => match[1]);
}
function chosen(organization: string) {
  return neverAReference(renderToStaticMarkup(createElement(ChosenCustomers, { organization })));
}

describe('the shop picker', () => {
  beforeEach(() => {
    state.locale = 'en'; state.organizations = [FIRST, SECOND]; state.names = undefined; state.read = null;
    vi.mocked(request).mockReset();
  });

  it('calls each shop by its public name', () => {
    state.names = { [FIRST]: 'Sample Watch House', [SECOND]: 'Sample Time Atelier' };
    expect(choices()).toEqual([en.personal, 'Sample Watch House', 'Sample Time Atelier']);
    expect(state.read?.key).toEqual(['quote-shop-names', FIRST, SECOND]);
  });

  it.each([['en', en], ['ar', ar]] as const)('numbers a shop whose name is not read, in %s', (locale, copy) => {
    state.locale = locale;
    expect(choices()).toEqual([copy.personal, `${copy.business} 1`, `${copy.business} 2`]);
    state.names = { [SECOND]: 'Sample Time Atelier' };
    expect(choices()).toEqual([copy.personal, `${copy.business} 1`, 'Sample Time Atelier']);
    state.organizations = [FIRST]; state.names = {};
    expect(choices()).toEqual([copy.personal, copy.business]);
  });

  it.each([['en', en], ['ar', ar]] as const)('names the chosen shop the same way beside its customers, in %s', (locale, copy) => {
    state.locale = locale;
    const sentence = (business: string) => `<p>${fill(copy.chosenEmpty, { business })}</p>`;
    expect(chosen(SECOND)).toBe(sentence(`${copy.business} 2`));
    state.names = { [SECOND]: 'Sample Time Atelier' };
    expect(chosen(SECOND)).toBe(sentence('Sample Time Atelier'));
    state.organizations = [FIRST]; state.names = {};
    expect(chosen(FIRST)).toBe(sentence(copy.yourBusiness));
  });

  it.each([['en', en, 'Demo profile, not affiliated'], ['ar', ar, 'ملف تجريبي، بلا ارتباط رسمي']] as const)('says a presented business is not affiliated wherever it names one, in %s', (locale, copy, note) => {
    state.locale = locale;
    state.names = { [FIRST]: 'Atamian', [SECOND]: 'Sample Time Atelier' };
    expect(choices()).toEqual([copy.personal, `Atamian (${note})`, 'Sample Time Atelier']);
    expect(chosen(FIRST)).toBe(`<p>${fill(copy.chosenEmpty, { business: `Atamian (${note})` })}</p>`);
  });

  it('offers no choice and reads nothing for a person with no shop', () => {
    state.organizations = [];
    expect(choices()).toEqual([]);
    expect(state.read).toBeNull();
  });

  it('reads each public record and leaves out one that fails or has no name', async () => {
    const third = '5d0a7c92-e4b1-4f3a-8c26-91b7d05e3a48';
    vi.mocked(request).mockImplementation(async path => {
      if (path.endsWith(FIRST)) return { public_name: '  Sample Watch House ' };
      if (path.endsWith(SECOND)) throw new Error('unavailable');
      return { public_name: ' ' };
    });
    const names = await shopNamesRead([FIRST, SECOND, third]).ask(new AbortController().signal);
    expect(names).toEqual({ [FIRST]: 'Sample Watch House' });
    expect(vi.mocked(request).mock.calls.map(call => call[0]))
      .toEqual([FIRST, SECOND, third].map(id => `/api/web/v1/identity/v1/businesses/${id}`));
  });
});
