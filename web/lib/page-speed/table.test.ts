import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PAGE_TABLE, createPageMatcher, matchPage, pathParts, type PageRow } from './table';
import { pageFor } from './pages';

const web = fileURLToPath(new URL('../../',import.meta.url));
function appRoutes(directory = join(web,'app'), parts:string[] = []):string[] {
  const routes:string[] = [];
  for (const entry of readdirSync(directory,{withFileTypes:true})) {
    if (entry.isDirectory()) routes.push(...appRoutes(join(directory,entry.name),entry.name.startsWith('(') ? parts : [...parts,entry.name]));
    else if (entry.name === 'page.tsx') routes.push('/'+parts.join('/'));
  }
  return routes;
}
type Contract = {route:string;kind:string;read:string};
function contracts():Contract[] {
  const rows:Contract[] = [];
  for (const file of ['lib/page-speed/pages.json','shell/foundation/pages.json']) rows.push(...JSON.parse(readFileSync(join(web,file),'utf8')));
  for (const feature of readdirSync(join(web,'features'))) {
    const file = join(web,'features',feature,'delivery-contract.json');
    if (existsSync(file)) {const declared = JSON.parse(readFileSync(file,'utf8'));rows.push(...(Array.isArray(declared) ? declared : [declared]));}
  }
  return rows;
}

describe('the engine table covers the real app pages',()=>{
  it('lists every page folder exactly once, and nothing that is not a page',()=>{
    const listed = PAGE_TABLE.map(row=>row.route), routes = appRoutes();
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual([...routes].sort());
  });
  it('agrees with every page contract on whether the page asks anything',()=>{
    for (const contract of contracts()) {
      const row = PAGE_TABLE.find(entry=>entry.route === contract.route);
      expect(row,contract.route).toBeDefined();
      expect(row!.read === 'none',contract.route).toBe(contract.kind !== 'reads');
      if (contract.read === 'page-demo') expect(row!.read).toBe('page-demo');
    }
  });
  it('says why a page is kept out of warming, and names a read for every page that warms one',()=>{
    for (const row of PAGE_TABLE) {
      if (!row.warm) expect(row.why?.trim().length ?? 0,row.route).toBeGreaterThanOrEqual(10);
      expect(Boolean(row.reads),row.route).toBe(!['none','open-only'].includes(row.read));
      expect(Object.isFrozen(row)).toBe(true);
    }
    expect(Object.isFrozen(PAGE_TABLE)).toBe(true);
  });
});

describe('addresses with parameters',()=>{
  const row = (route:string,extra:Partial<PageRow> = {}):PageRow=>({route,read:'open-only',warm:true,...extra});
  it('a fixed word beats one part, which beats a catch-all, which beats an optional catch-all',()=>{
    const match = createPageMatcher([row('/shop/[[...rest]]'),row('/shop/[...rest]'),row('/shop/[id]'),row('/shop/new')]);
    expect(match('/shop/new')?.route).toBe('/shop/new');
    expect(match('/shop/one')).toMatchObject({route:'/shop/[id]',params:{id:'one'}});
    expect(match('/shop/one/two')).toMatchObject({route:'/shop/[...rest]',params:{rest:['one','two']}});
    expect(match('/shop')).toMatchObject({route:'/shop/[[...rest]]',params:{}});
  });
  it('decodes each part once and refuses empty, dot, undecodable and hidden-separator parts',()=>{
    expect(pathParts('/watches/caf%C3%A9')).toEqual(['watches','café']);
    for (const path of ['/watches//x','/watches/..','/watches/.','/watches/%E0%A4%A','/watches/a%2Fb','watches']) expect(pathParts(path),path).toBeNull();
    expect(matchPage('/watches/seiko-5')).toMatchObject({route:'/watches/[id]',params:{id:'seiko-5'}});
    expect(matchPage('/watches/a%2Fb')).toBeNull();
  });
  it('a parameter the page itself refuses never matches',()=>{
    const id = '7a2e9c41-5b3d-4f8e-a6c0-2d9b1e4f7a35';
    expect(matchPage('/buyer/auctions/id')).toBeNull();expect(matchPage(`/buyer/auctions/${id}`)?.params).toEqual({listingId:id});
    expect(matchPage('/operations/dashboard/queues/moderation')?.route).toBe('/operations/dashboard/queues/[key]');
    expect(matchPage('/operations/dashboard/queues/other')).toBeNull();
    expect(matchPage('/passports/not-an-id')).toBeNull();
  });
  it('a catch-all only ends a route, and an unreadable part is refused when the table is made',()=>{
    expect(()=>createPageMatcher([row('/a/[...rest]/b')])).toThrow('A catch-all must end its route');
    expect(()=>createPageMatcher([row('/A')])).toThrow('Unreadable page route part');
  });
});

describe('what a warm may prepare',()=>{
  it('every table page warms through the locale prefix, and the money step never does',()=>{
    for (const path of ['/en/watches','/ar/watches/seiko-5','/en/orders','/ar/seller/listings','/en/business/work?organization_id=a']) expect(pageFor(path),path).not.toBeNull();
    expect(pageFor('/en/checkout')).toBeNull();expect(pageFor('/ar/checkout/order-1')).toBeNull();
    expect(pageFor('/en/orders/one')?.read).toBe('open-only');
  });
  it('a page with a shared read builds it from the address it was warmed with',async()=>{
    const watch = pageFor('/en/watches/seiko-5')!, build = await watch.reads!();
    expect(build({params:watch.params,query:new URLSearchParams()}).map(read=>read.key)).toEqual([['discovery.watch.v1','seiko-5']]);
    const search = pageFor('/en/watches?brand=Seiko')!, list = (await search.reads!())({params:search.params,query:new URLSearchParams('brand=Seiko')});
    expect(list).toHaveLength(1);expect(list[0].key[0]).toBe('discovery.search.v1');
    const refused = (await search.reads!())({params:{},query:new URLSearchParams('min_price=9&max_price=1')});expect(refused).toEqual([]);
    const seller = pageFor('/en/sellers/shop-1')!, sellerReads = (await seller.reads!())({params:seller.params,query:new URLSearchParams()});
    expect(sellerReads.map(read=>read.key[0])).toEqual(['discovery.seller-listings.v1','orders.completed-sales.v1']);
    expect(sellerReads.every(read=>read.warm === 'safe')).toBe(true);
  });
});
