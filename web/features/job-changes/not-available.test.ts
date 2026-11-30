import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ session: 'signed-out', locale: 'en' as 'en' | 'ar' }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => state.locale }));
vi.mock('@/features/identity/session', () => ({ useSessionState: () => state.session, signInHref: (next: string, locale: string) => `/${locale}/account?next=${encodeURIComponent(next)}` }));
vi.mock('@/shell/foundation/page', () => ({
  PageFrame: ({ children }: { children: ReactNode }) => createElement('section', null, children),
  PageBody: ({ children }: { children: ReactNode }) => createElement('div', null, children),
  PageHeader: ({ title }: { title: string }) => createElement('h1', null, title),
}));
import NotAvailable, { words } from './not-available';
const render = () => renderToStaticMarkup(createElement(NotAvailable));
describe('job changes before the service is connected', () => {
  beforeEach(() => { state.session = 'signed-out'; state.locale = 'en'; });
  it('tells a guest it is not available and offers sign in and the jobs', () => {
    for (const locale of ['en', 'ar'] as const) {
      state.locale = locale;
      const html = render();
      expect(html).toContain(words[locale].heading);
      expect(html).toContain(words[locale].guest);
      expect(html).toContain(`/${locale}/account?next=${encodeURIComponent('/business/work')}`);
      expect(html).toContain(`href="/${locale}/business/work"`);
    }
  });
  it('shows signed-in staff the way to the jobs without asking them to sign in', () => {
    state.session = 'authenticated';
    const html = render();
    expect(html).toContain(words.en.staff);
    expect(html).toContain('href="/en/business/work"');
    expect(html).not.toContain(words.en.signIn);
  });
});
