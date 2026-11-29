import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ArrowLeft, Plus, RefreshCw } from 'lucide-react';
import { LocaleContext } from '../shell/locale-context';
import { HeaderActionButtons, HeaderTabs, leadSlot, PageBody, PageFrame, PageHeader, PageLoading } from '../shell/foundation/page';
import { PageHeader as OlderHeader } from '../shell/page-header';

/* The header's lead line holds one of two things only: a back control to where the page
 * was reached from, or a family bar of the page's sibling pages. Short words an older
 * call site put there go under the title at the count's size instead. */

vi.mock('next/navigation', () => ({ usePathname: () => '/en/watches/omega-seamaster', useRouter: () => ({ push: vi.fn() }) }));
vi.mock('next/link', () => ({ default: ({ href, children, prefetch, ...props }: Record<string, unknown>) => { void prefetch; return <a href={String(href)} {...props}>{children as never}</a>; } }));

const draw = (node: React.ReactNode, locale: 'en' | 'ar' = 'en') => renderToStaticMarkup(<LocaleContext.Provider value={locale}>{node}</LocaleContext.Provider>);
const lead = (html: string) => html.match(/<div class="bt-header-lead">(.*?)<\/div><div class="bt-header-titlerow"/)?.[1];
/** A link the way older pages wrote their way back: an arrow and the place's name. */
const linkBack = (href: string, name: string) => <a href={href}><ArrowLeft aria-hidden="true"/>{name}</a>;

describe('leadSlot', () => {
  it('turns a link into the back control, named by the link\'s own words without its icon', () => {
    expect(leadSlot(linkBack('/en/watches', 'Watches'))).toEqual({ back: { href: '/en/watches', label: 'Watches', say: 'aloud' } });
  });
  it('reads a label that already says "Back to" as it is', () => {
    expect(leadSlot(linkBack('/en/sellers', 'Back to sellers')).back?.say).toBe('whole');
    expect(leadSlot(linkBack('/ar/sellers', 'العودة إلى البائعين')).back?.say).toBe('whole');
  });
  it('turns words into the sub-line, and nothing into nothing', () => {
    expect(leadSlot('Every watch you follow, in one place.')).toEqual({ sub: 'Every watch you follow, in one place.' });
    const words = <span>Account</span>;
    expect(leadSlot(words)).toEqual({ sub: words });
    for (const empty of [undefined, null, false, '']) expect(leadSlot(empty)).toEqual({});
  });
});

describe('the header\'s lead line', () => {
  it('holds the back control for a page reached from a list', () => {
    const html = draw(<PageHeader title="Omega Seamaster" back={{ href: '/en/watches', label: 'Watches' }}/>);
    const line = lead(html);
    expect(line).toContain('class="bt-header-back"');
    expect(line).toContain('href="/en/watches"');
    expect(line).toContain('<span class="sr-only">Back to </span>Watches');
    expect(line).not.toMatch(/<(?:p|h\d|button)\b/);
  });

  it('holds a family bar, and the back control wins when a page has both', () => {
    const family = <nav aria-label="Settings sections" className="bt-settings-family"/>;
    expect(lead(draw(<PageHeader title="Settings" family={family}/>))).toContain('bt-settings-family');
    const both = lead(draw(<PageHeader title="Settings" family={family} back={{ href: '/en', label: 'Home' }}/>));
    expect(both).toContain('bt-header-back');
    expect(both).not.toContain('bt-settings-family');
  });

  it('shows an older page\'s link back as the back control, in either language', () => {
    expect(lead(draw(<OlderHeader title="Omega" lead={linkBack('/en/watches', 'Watches')}/>))).toContain('<span class="sr-only">Back to </span>Watches');
    expect(lead(draw(<OlderHeader title="أوميغا" lead={linkBack('/ar/watches', 'الساعات')}/>, 'ar'))).toContain('<span class="sr-only">العودة إلى </span>الساعات');
  });

  it('puts an older page\'s words under the title at the count\'s size, never in the lead line', () => {
    const html = draw(<OlderHeader title="Sellers" lead="Dealers and private sellers" count="42 sellers"/>);
    expect(lead(html)).toBeUndefined();
    expect(html).not.toContain('bt-header-lead');
    expect(html).toContain('<p class="bt-header-count">42 sellers</p><p class="bt-header-sub">Dealers and private sellers</p>');
  });

  it('draws no lead line for a page with neither', () => {
    expect(draw(<PageHeader title="Watches" count="1,000 watches"/>)).not.toContain('bt-header-lead');
  });
});

describe('the one header', () => {
  it('draws one title, its count, the tab row and the pinned strip in the shared card', () => {
    const html = draw(<OlderHeader title="Settings" count="Your account" nav={<div className="bt-header-tabs hx-tabs"/>}/>);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('<h1 id="page-title" class="bt-header-title">Settings</h1>');
    expect(html).toMatch(/^<div class="bt-page-header bt-header hx-wrap hx-sys hx-onpage"><div class="bt-header-zone"><span class="bt-header-strip" aria-hidden="true"><\/span><header class="bt-header-panel hx-head" data-opt="A" data-nav="">/);
    expect(html).toContain('<div class="bt-header-nav hx-navrow" data-bt-glance=""><div class="bt-header-tabs hx-tabs"></div></div>');
  });

  it('draws its actions on the foundation button, busy without a spinning icon', () => {
    const html = draw(<HeaderActionButtons actions={[
      { id: 'add', label: 'Add a watch', phoneLabel: 'Add', icon: Plus, primary: true },
      { id: 'refresh', label: 'Refresh the list', icon: RefreshCw, busy: true },
    ]}/>);
    expect(html.match(/class="bt-button[^"]*bt-header-act[^"]*"/g)).toHaveLength(2);
    expect(html).toContain('bt-header-act-primary');
    expect(html).toContain('aria-label="Add a watch"');
    expect(html).toContain('<span class="bt-header-act-label bt-header-act-label-phone">Add</span>');
    expect(html).toMatch(/aria-label="Refresh the list"[^>]*aria-busy="true"|aria-busy="true"[^>]*aria-label="Refresh the list"/);
    expect(html).not.toContain('animate-spin');
    expect(html).not.toContain('data-hx-tip');
  });

  it('draws its search on the foundation field, with its label for assistive technology', () => {
    const html = draw(<PageHeader title="Watches" search={{ label: 'Search watches', placeholder: 'Brand or model', value: '', onChange: () => {} }}/>);
    expect(html).toContain('<div class="bt-header-search">');
    expect(html).toMatch(/<label[^>]*class="bt-field-label"[^>]*>Search watches<\/label>/);
    expect(html).toMatch(/<input[^>]*type="search"[^>]*class="bt-input"/);
    expect(html).not.toContain('pg-search-field');
  });

  it('keeps the loading frame at the card\'s own size, with placeholders where the words go', () => {
    const html = draw(<PageLoading label="Loading watches"/>);
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('<div class="bt-page-header bt-header hx-wrap hx-sys hx-onpage"><div class="bt-header-zone"><div class="bt-header-panel hx-head" data-opt="A"><div class="bt-header-titlerow">');
    expect(html).toMatch(/<span class="bt-header-title"><[^>]*bt-skeleton/);
    expect(html).toMatch(/<span class="bt-header-count"><[^>]*bt-skeleton/);
    expect(html).not.toContain('<h1');
  });

  it('draws a title known before the data as its words, where the page title lands', () => {
    const html = draw(<PageLoading label="Loading saved searches" title="Saved searches"/>);
    expect(html).toContain('<span class="bt-header-title">Saved searches</span>');
    expect(html).toMatch(/<span class="bt-header-count"><[^>]*bt-skeleton/);
  });

  it('draws rows alone inside a page body, under the page\'s own header', () => {
    const html = draw(<PageFrame><PageHeader title="Fraud signals"/><PageBody><PageLoading label="Loading signals" title="Ignored here"/></PageBody></PageFrame>);
    expect(html.match(/bt-header-panel/g)).toHaveLength(1);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('<div class="bt-page-wait" role="status" aria-label="Loading signals" aria-busy="true">');
    expect(html.match(/bt-row-skeleton"/g)).toHaveLength(3);
    expect(html).not.toContain('Ignored here');
  });
});

describe('the header tab row', () => {
  it('is page navigation named by its label', () => {
    const html = draw(<HeaderTabs label="Account sections" value="profile" onChange={() => {}} items={[{ id: 'profile', href: '/en/settings', label: 'Profile' }, { id: 'security', href: '/en/settings/security', label: 'Security' }]}/>);
    expect(html).toMatch(/<nav[^>]*aria-label="Account sections"/);
    expect(html.match(/<nav\b/g)).toHaveLength(1);
  });
});
