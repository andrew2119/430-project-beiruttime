import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { MouseEvent } from 'react';
import { LocaleContext } from '../shell/locale-context';
import { BackControl, type BackControlProps } from '../shell/foundation/back-control';

/* The shared back control: an arrow and the destination's name, read as "Back to" the
 * name. A plain press steps back through the return memory (history back, or the
 * destination's last-used address at its place); a modified or secondary press is the
 * link's own, such as opening the destination in a new tab. */

const seen = vi.hoisted(() => ({ link: null as null | Record<string, unknown>, router: { push: (() => {}) as (href: string) => void } }));
const memory = vi.hoisted(() => ({ goBack: (() => {}) as (router: unknown, target: unknown) => void }));
vi.mock('next/navigation', () => ({ useRouter: () => seen.router }));
vi.mock('next/link', () => ({ default: ({ href, children, prefetch, ...props }: Record<string, unknown>) => {
  seen.link = { href, prefetch, ...props };
  const { onClick, ...shown } = props; void onClick;
  return <a href={String(href)} data-prefetch={String(prefetch)} {...shown}>{children as never}</a>;
} }));
vi.mock('../shell/foundation/return-memory', () => ({ goBack: (router: unknown, target: unknown) => memory.goBack(router, target) }));

beforeEach(() => {
  seen.link = null;
  seen.router = { push: vi.fn() };
  memory.goBack = vi.fn();
});

const draw = (props: BackControlProps, locale: 'en' | 'ar' = 'en') => renderToStaticMarkup(<LocaleContext.Provider value={locale}><BackControl {...props}/></LocaleContext.Provider>);
type Press = Partial<Pick<MouseEvent<HTMLAnchorElement>, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'defaultPrevented'>>;
/** Press the drawn control as a person would, and let the memory's import settle. */
async function press(init: Press = {}) {
  const event = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, defaultPrevented: false, ...init, preventDefault: vi.fn() };
  (seen.link?.onClick as (event: unknown) => void)(event);
  await vi.dynamicImportSettled();
  return event;
}

describe('the back control', () => {
  it('names its destination as an arrow and the name, read as "Back to" the name', () => {
    const html = draw({ href: '/en/watches', label: 'Watches' });
    expect(html).toContain('class="bt-header-back"');
    expect(html).toContain('href="/en/watches"');
    const mark = html.match(/<svg\b[^>]*>/)?.[0] ?? '';
    expect(mark).toContain('aria-hidden="true"');
    expect(mark).toMatch(/class="[^"]*\bbt-header-back-mark\b/);
    expect(html).toContain('<span class="bt-header-back-name"><span class="sr-only">Back to </span>Watches</span>');
    expect(draw({ href: '/ar/watches', label: 'الساعات' }, 'ar')).toContain('<span class="sr-only">العودة إلى </span>الساعات');
  });

  it('can say "Back to" on screen, or leave a label that already says it as it is', () => {
    expect(draw({ href: '/en/sellers', label: 'Sellers', say: 'shown' })).toContain('<span class="bt-header-back-name">Back to Sellers</span>');
    const whole = draw({ href: '/en/sellers', label: 'Back to sellers', say: 'whole' });
    expect(whole).toContain('<span class="bt-header-back-name">Back to sellers</span>');
    expect(whole).not.toContain('sr-only');
  });

  it('never prefetches: a press goes through the memory, not the link', () => {
    draw({ href: '/en/watches', label: 'Watches' });
    expect(seen.link?.prefetch).toBe(false);
  });

  it('marks a destination whose tabs count as it as reached within its section, and any other as a return', () => {
    expect(draw({ href: '/en/settings', label: 'Settings', nested: true })).toContain('data-arrive="within"');
    expect(draw({ href: '/en/watches', label: 'Watches' })).toContain('data-arrive="return"');
  });

  it('steps back through the memory on a plain press, after the page\'s own step', async () => {
    const order: string[] = [];
    memory.goBack = vi.fn(() => void order.push('back'));
    draw({ href: '/en/sellers', label: 'Sellers', nested: true, onBack: () => order.push('page') });
    const event = await press();
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(memory.goBack).toHaveBeenCalledWith(seen.router, { href: '/en/sellers', nested: true });
    expect(order).toEqual(['page', 'back']);
    expect(seen.router.push).not.toHaveBeenCalled();
  });

  it.each([
    ['a press with Command', { metaKey: true }],
    ['a press with Control', { ctrlKey: true }],
    ['a press with Shift', { shiftKey: true }],
    ['a press with Option', { altKey: true }],
    ['a middle press', { button: 1 }],
    ['a press a page handler already took', { defaultPrevented: true }],
  ] as const)('leaves %s to the link', async (_, init) => {
    const onBack = vi.fn();
    draw({ href: '/en/watches', label: 'Watches', onBack });
    const event = await press(init);
    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();
    expect(memory.goBack).not.toHaveBeenCalled();
  });
});
