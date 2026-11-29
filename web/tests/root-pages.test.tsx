import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LocaleContext } from '../shell/locale-context';
import { State } from '../shell/primitives';
import NotFound from '../app/not-found';
import ErrorPage from '../app/error';

const request = vi.hoisted(() => ({ locale: 'en' }));
vi.mock('next/headers', () => ({ headers: async () => new Headers({ 'x-bt-locale': request.locale }) }));
vi.mock('next/link', () => ({ default: ({ href, children, prefetch, ...props }: Record<string, unknown>) => { void prefetch; return createElement('a', { href: String(href), ...props }, children as never); } }));

const headingsOne = (html: string) => html.match(/<h1[\s>]/g)?.length ?? 0;

describe('root pages', () => {
  for (const locale of ['en', 'ar'] as const) {
    it(`renders exactly one h1 on the root not-found page in ${locale}`, async () => {
      request.locale = locale;
      const html = renderToStaticMarkup(await NotFound());
      expect(headingsOne(html)).toBe(1);
    });
    it(`renders exactly one h1 on the root error page in ${locale}`, () => {
      const html = renderToStaticMarkup(createElement(LocaleContext, { value: locale }, createElement(ErrorPage, { error: new Error('failed'), reset: () => {} })));
      expect(headingsOne(html)).toBe(1);
    });
  }
  it('keeps the empty-state title an h2 under a page that has its own h1', () => {
    const html = renderToStaticMarkup(createElement(State, { title: 'Nothing here yet', body: '' }));
    expect(headingsOne(html)).toBe(0);
    expect(html).toContain('<h2 class="pg-empty-title">Nothing here yet</h2>');
  });
});
