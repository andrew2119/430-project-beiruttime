import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { NavEntry } from '../registry-types';
import { ShellDock, ShellNavigation, currentRow } from '../shell/foundation/navigation';

vi.mock('next/link',()=>({default:({href,children,prefetch,...props}:Record<string,unknown>)=>{void prefetch;return <a href={String(href)} {...props}>{children as never}</a>;},useLinkStatus:()=>({pending:false})}));
// A private seller sees the buying, selling and marketplace groups, so every row below is drawn.
const access = vi.hoisted(()=>({roles:['public','private_seller'] as string[]}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:null,roles:access.roles})}));

const row = (id:string,href:string,area:NavEntry['area'],bottom=false):NavEntry => ({id,href,label:{en:id,ar:id},order:0,area,roles:['public'],bottom});
const rows = [
  row('watches','/watches','storefront',true), row('services','/services','storefront',true), row('about','/about','storefront'),
  row('buying-inbox','/inbox','account',true), row('selling-inbox','/inbox','seller'), row('reservations','/checkout','account'),
  row('listings','/seller/listings','seller'), row('dashboard','/seller/dashboard','seller'), row('operations','/operations/dashboard','operator'), row('moderation','/operations/moderation','operator'),
];
const current = (html:string) => [...html.matchAll(/<a [^>]*aria-current="page"[^>]*>/g)].length;

describe('the sidebar marks one row, the one for the page in view', () => {
  it('two rows that lead to one address never both read as current', () => {
    for (const path of ['/en/inbox','/ar/inbox']) {
      expect(current(renderToStaticMarkup(<ShellNavigation entries={rows} locale="en" path={path}/>))).toBe(1);
      expect(current(renderToStaticMarkup(<ShellDock entries={rows} locale="en" path={path} open={false} onMenu={()=>{}}/>))).toBe(1);
    }
  });
  it('a business member with Inbox under buying and under the business sees one of them current', () => {
    access.roles = ['public','dealer'];
    try {
      const html = renderToStaticMarkup(<ShellNavigation entries={[row('private-inbox','/inbox','account')]} locale="en" path="/en/inbox"/>);
      expect(html.match(/href="\/en\/inbox"/g)).toHaveLength(2);
      expect(current(html)).toBe(1);
    } finally { access.roles = ['public','private_seller']; }
  });
  it('a shortcut stays marked when another row to the same address comes first', () => {
    const twice = [row('buying-inbox','/inbox','account'), row('selling-inbox','/inbox','seller',true)];
    const dock = renderToStaticMarkup(<ShellDock entries={twice} locale="en" path="/en/inbox" open={false} onMenu={()=>{}}/>);
    expect(current(dock)).toBe(1);
    expect(dock).not.toContain('bt-shell-dock-menu-current');
  });
  it('a row the visitor may not open is never marked, and the phone bar marks More', () => {
    const gated:NavEntry[] = [{...row('operations','/operations/dashboard','operator',true),roles:['operator']}, row('about','/about','storefront',true)];
    expect(current(renderToStaticMarkup(<ShellNavigation entries={gated} locale="en" path="/en/operations/dashboard"/>))).toBe(0);
    const dock = renderToStaticMarkup(<ShellDock entries={gated} locale="en" path="/en/operations/dashboard" open={false} onMenu={()=>{}}/>);
    expect(current(dock)).toBe(0);
    expect(dock).toContain('bt-shell-dock-menu-current');
  });
  it.each([
    ['/en/watches','watches'], ['/en/watches/one','watches'], ['/en/passports/one','watches'], ['/en/questions/one','watches'],
    ['/en/care','services'], ['/en/care/one','services'], ['/en/help','about'], ['/en/cancellations','reservations'], ['/en/checkout/one','reservations'],
    ['/en/seller/lifecycle','listings'], ['/en/seller/listings/one','listings'], ['/en/seller/payout-recipient','dashboard'],
    ['/en/operations/verification','operations'], ['/en/operations/moderation','moderation'], ['/en/operations/dashboard/queues/one','operations'],
  ])('%s belongs to the %s row', (path,id) => {
    expect(currentRow(rows,path)?.id).toBe(id);
    expect(current(renderToStaticMarkup(<ShellNavigation entries={rows} locale="en" path={path}/>))).toBe(1);
  });
  it('a seller page marks no row, since the menu cannot tell a business from a private seller', () => {
    for (const path of ['/en/sellers/one','/ar/sellers/one']) {
      expect(currentRow(rows,path)).toBeUndefined();
      expect(current(renderToStaticMarkup(<ShellNavigation entries={rows} locale="en" path={path}/>))).toBe(0);
    }
  });
  it('a page that belongs to no permitted row marks none, and the phone bar marks More', () => {
    expect(current(renderToStaticMarkup(<ShellNavigation entries={rows} locale="en" path="/en/settings"/>))).toBe(0);
    const dock = renderToStaticMarkup(<ShellDock entries={rows} locale="en" path="/en/settings" open={false} onMenu={()=>{}}/>);
    expect(current(dock)).toBe(0);
    expect(dock).toContain('bt-shell-dock-menu-current');
  });
});
