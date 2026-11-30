import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
import { copy } from './copy';

const current = vi.hoisted(() => ({ state: 'restoring', locale: 'en' as 'en' | 'ar', session: null as unknown, read: {} as unknown }));
vi.mock('@/features/identity/session', async importOriginal => ({
  ...await importOriginal<typeof import('@/features/identity/session')>(),
  useSession: () => current.session, useSessionState: () => current.state,
  refreshSession: vi.fn(), authenticatedRequest: vi.fn(),
}));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => current.locale }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock('@/lib/page-speed/read', () => ({ usePageRead: () => current.read }));
vi.mock('../authorized-work/business-select', () => ({ default: () => null }));
vi.mock('@/shell/foundation/page', () => ({
  PageFrame: ({children}: {children: ReactNode}) => createElement('section', null, children),
  PageBody: ({children}: {children: ReactNode}) => createElement('div', null, children),
  PageHeader: () => null,
}));
vi.mock('@beirut-time/ui/foundation', () => ({
  State: ({title, body, children, kind = 'empty'}: {title: string; body?: string; children?: ReactNode; kind?: string}) => createElement('div', {'data-state': kind}, title, body, children),
  Button: ({children, onClick}: {children: ReactNode; onClick?: () => void}) => createElement('button', {onClick}, children),
  ButtonLink: ({children, href}: {children: ReactNode; href: string}) => createElement('a', {href}, children),
  Card: ({children}: {children: ReactNode}) => createElement('section', null, children),
  RowSkeleton: () => createElement('i'),
}));
import LifecyclePage, { OwnListings } from './view';

describe.each(['en', 'ar'] as const)('session recovery in %s', locale => {
  it.each(['restoring', 'unavailable', 'signed-out'])('renders actionable %s state', state => {
    current.locale = locale;
    current.state = state;
    current.session = null;
    const html = renderToStaticMarkup(createElement(LifecyclePage));
    const t = copy[locale];
    expect(html).not.toContain('<form');
    if (state === 'restoring') {
      expect(html).toContain('data-state="loading"');
      expect(html).toContain(t.sessionLoading);
      expect(html).not.toContain(t.signInAction);
    } else if (state === 'unavailable') {
      expect(html).toContain(t.sessionUnavailable);
      expect(html).toContain(`<button>${t.sessionRetry}</button>`);
      expect(html).not.toContain('href=');
    } else {
      expect(html).toContain(t.signIn);
      expect(html).toContain(`href="/${locale}/account?next=%2Fseller%2Flifecycle"`);
      expect(html).toContain(t.signInAction);
    }
  });
});

const published = '00000000-0000-4000-8000-000000000001', draft = '00000000-0000-4000-8000-000000000002';
const row = (id: string, status: string, model: string) => ({ id, status, is_demo: false, facts: { brand: 'Omega', model } });

describe.each(['en', 'ar'] as const)('the seller listings in %s', locale => {
  const t = copy[locale];

  it('says what is coming and asks nobody to type a reference', () => {
    current.locale = locale;
    current.session = { access_fingerprint: 'seller', principal: { organization_grants: [] } };
    current.read = {};
    const html = renderToStaticMarkup(createElement(LifecyclePage));
    expect(html).toContain(t.coming);
    expect(html).toContain(t.renewal);
    expect(html).not.toContain('<input');
    expect(html).not.toContain('<form');
  });

  it('names each listing, edits any and withdraws only a published one', () => {
    current.locale = locale;
    current.read = { data: { items: [row(published, 'published', 'Speedmaster'), row(draft, 'draft', 'Seamaster')], next_cursor: null } };
    const html = renderToStaticMarkup(createElement(OwnListings, { fingerprint: 'seller', organization: '' }));
    expect(html).toContain('Omega Speedmaster');
    expect(html).toContain(`href="/${locale}/seller/listings/${published}"`);
    expect(html).toContain(`href="/${locale}/seller/listings/${draft}"`);
    expect(html).toContain(`href="/${locale}/seller/withdrawals?listing=${published}"`);
    expect(html).not.toContain(`withdrawals?listing=${draft}`);
    // A reference may sit in a link, never in what is read.
    expect(html.replace(/<[^>]*>/g, ' ')).not.toContain(published);
  });

  it('says what opens the listings to a seller who is not approved yet', () => {
    current.locale = locale;
    current.read = { error: new ApiError(403, 'access_denied', '') };
    const html = renderToStaticMarkup(createElement(OwnListings, { fingerprint: 'seller', organization: '' }));
    expect(html).toContain(t.needsApproval);
    expect(html).toContain(`href="/${locale}/seller/verification"`);
  });
});

it('uses the agreed wording for what is not offered yet', () => {
  expect(copy.en.coming).toBe('Pause and relist are coming in the next update');
  expect(copy.en.renewal).toBe('Listings stay up until sold or withdrawn, so there is nothing to renew');
});
