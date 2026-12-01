import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

/*
 * On a phone a long page title is drawn on one clipped line until hydrated code measures its row
 * and picks a fit. A page part streamed in late can show its title before React hydrates it, so a
 * reader that looked then saw the clipped title (Safari's engine, the about page). A row says it
 * was measured with data-bt-fit-ready, and server HTML, never measured, must not say so.
 */
vi.mock('@/shell/locale-context', () => ({ useLocale: () => 'en' }));
vi.mock('../shell/locale-context', () => ({ useLocale: () => 'en' }));

describe('a page title row says when it was measured', () => {
  it('a server-drawn title row is not marked measured, for both page headers', async () => {
    const { PageHeader: FoundationHeader } = await import('../shell/foundation/page');
    const { PageHeader } = await import('../shell/page-header');
    for (const html of [
      renderToStaticMarkup(createElement(FoundationHeader, { title: 'Your next chapter, carefully considered.' })),
      renderToStaticMarkup(createElement(PageHeader, { title: 'Your next chapter, carefully considered.' })),
    ]) {
      expect(html).toContain('class="hx-titlerow"');
      expect(html).not.toContain('data-bt-fit-ready');
      expect(html).not.toContain('data-fit');
    }
  });

  it('the measuring hook starts unmeasured and both headers draw the marker from it', async () => {
    const { readFileSync } = await import('node:fs');
    const read = (file: string) => readFileSync(new URL(file, import.meta.url), 'utf8');
    expect(read('../shell/header-tips.tsx')).toContain('React.useState<"" | "tight" | "squeeze" | "wrap" | null>(null)');
    expect(read('../shell/foundation/page.tsx')).toContain("data-bt-fit-ready={fit === null ? undefined : ''}");
    expect(read('../shell/page-header.tsx')).toContain("data-bt-fit-ready={fit===null?undefined:''}");
    expect(read('./browser/visual/at-rest.ts')).toContain(".hx-titlerow:visible:not([data-bt-fit-ready])");
  });
});
