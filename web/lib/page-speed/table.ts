import type { AnyPageRead } from './definition';

/** What a matched address hands to a page's warm: the decoded route parameters and the query string. */
export type PageAddress = Readonly<{params:Readonly<Record<string,string|readonly string[]>>;query:URLSearchParams}>;
/** Loads, only when a warm needs it, the reads a page asks first when it opens. */
export type PageReads = ()=>Promise<(address:PageAddress)=>readonly AnyPageRead[]>;
export type PageRow = Readonly<{
  /** The app route exactly as its folder names it: words, [one], [...some] and [[...any]]. */
  route:string;
  /** 'none': the page asks nothing. 'open-only': it asks only once open (private, or no shared read yet).
   * Any other value names the shared read a warm asks ahead of the press. */
  read:string;
  /** False keeps the page out of warming altogether; `why` then says what makes it unsafe to prepare. */
  warm:boolean;
  why?:string;
  /** A parameter the page itself would refuse never matches, so no warm is spent on it. */
  params?:Readonly<Record<string,RegExp|readonly string[]>>;
  reads?:PageReads;
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** One plain path part: never empty, never a dot step, never a hidden separator. */
const PART = /^[A-Za-z0-9][A-Za-z0-9._~-]{0,199}$/;
const open = (route:string):PageRow=>({route,read:'open-only',warm:true});
const none = (route:string):PageRow=>({route,read:'none',warm:true});

/**
 * Every app page, once. A route missing here is never warmed; the table test fails when a page
 * folder is added without a row. Private pages warm their route code only: their answers belong
 * to the signed-in person and are asked when the page opens.
 */
const ROWS:PageRow[] = [
  none('/'),none('/about'),none('/settings'),none('/help'),none('/sell'),none('/account/external'),none('/internal/components'),none('/internal/watch3d'),none('/image-credits'),none('/sample-tabs'),
  none('/operations/auction-exceptions'),
  {route:'/internal/page',read:'page-demo',warm:true,reads:async()=>{
    const {demoRead,demoRequest} = await import('@/internal/page/reads');
    return ({query})=>[demoRead(demoRequest(query.get('data'),query.get('page')))];
  }},
  {route:'/watches',read:'discovery.search.v1',warm:true,reads:async()=>{
    const [{searchRead},{readSearch,searchRangeError}] = await Promise.all([import('@/features/discovery/reads'),import('@/features/discovery/url-state')]);
    return ({query})=>{const state = readSearch(query);return searchRangeError(state) ? [] : [searchRead(state)];};
  }},
  {route:'/watches/[id]',read:'discovery.watch.v1',warm:true,params:{id:PART},reads:async()=>{
    const {watchRead} = await import('@/features/discovery/reads');
    return ({params})=>[watchRead(String(params.id))];
  }},
  {route:'/sellers/[id]',read:'seller-profile.public.v1',warm:true,params:{id:PART},reads:async()=>{
    const [{sellerListingsRead},{completedSalesRead}] = await Promise.all([import('@/features/discovery/reads'),import('@/features/seller-profile/read')]);
    return ({params})=>[sellerListingsRead(String(params.id),''),completedSalesRead(String(params.id))];
  }},
  {route:'/passports/[passport_id]',read:'passports.public.v1',warm:true,params:{passport_id:UUID},reads:async()=>{
    const {passportRead} = await import('@/features/passports/reads');
    return ({params})=>[passportRead(String(params.passport_id))];
  }},
  {route:'/checkout',read:'open-only',warm:false,why:'The money step asks for the price and stock at the moment it opens, never ahead.'},
  {route:'/checkout/[id]',read:'open-only',warm:false,why:'An order being paid is read fresh when it opens, never ahead of the press.'},
  {...open('/buyer/auctions/[listingId]'),params:{listingId:UUID}},
  {...open('/seller/listings/[id]'),params:{id:/^[0-9a-f-]{36}$/i}},
  {...open('/operations/dashboard/queues/[key]'),params:{key:['verification','moderation','inspection','disputes','quality']}},
  {...open('/orders/[id]'),params:{id:PART}},{...open('/deliveries/[id]'),params:{id:PART}},{...open('/returns/[id]'),params:{id:PART}},
  ...[
    '/account','/account/data','/account/security','/appointments','/auction-policy','/brand-quotes','/business','/business-intake',
    '/business/appointments','/business/cleaning','/business/contacts','/business/customizations','/business/job-changes','/business/membership','/business/payout-account',
    '/business/quality','/business/review-history','/business/work','/buyer','/buying','/cancellations','/care/cleaning','/care/enlargement',
    '/care/fit','/care/history','/care/jobs','/care/progress','/care/reduction','/consent','/custom-requests','/customize','/deliveries',
    '/disputes','/following','/inbox','/inbox/email','/messages','/notification-devices','/offers','/operations/audit','/operations/brand-grants',
    '/operations/dashboard','/operations/fraud-signals','/operations/inspections','/operations/moderation','/operations/payouts','/operations/verification','/orders',
    '/prices','/questions','/receipts','/refunds','/repair-quotes','/returns','/reviews','/saved','/saved-searches','/seller/auctions',
    '/seller/dashboard','/seller/import','/seller/lifecycle','/seller/listings','/seller/payout-recipient','/seller/payouts','/seller/records',
    '/seller/verification','/seller/withdrawals','/services',
  ].map(open),
];
export const PAGE_TABLE:readonly PageRow[] = Object.freeze(ROWS.map(row=>Object.freeze(row)));

type Part = Readonly<{kind:'word';text:string}|{kind:'one'|'some'|'any';name:string}>;
const RANK = {word:0,one:1,some:2,any:3} as const;
function partOf(text:string):Part {
  const any = /^\[\[\.\.\.(\w+)\]\]$/.exec(text), some = /^\[\.\.\.(\w+)\]$/.exec(text), one = /^\[(\w+)\]$/.exec(text);
  if (any) return {kind:'any',name:any[1]};if (some) return {kind:'some',name:some[1]};if (one) return {kind:'one',name:one[1]};
  if (!/^[a-z0-9-]+$/.test(text)) throw new Error(`Unreadable page route part: ${text}`);
  return {kind:'word',text};
}
type Compiled = Readonly<{row:PageRow;parts:readonly Part[];rank:readonly number[]}>;
function compile(row:PageRow):Compiled {
  const parts = row.route === '/' ? [] : row.route.slice(1).split('/').map(partOf);
  if (parts.slice(0,-1).some(part=>part.kind === 'some' || part.kind === 'any')) throw new Error(`A catch-all must end its route: ${row.route}`);
  return {row,parts,rank:parts.map(part=>RANK[part.kind])};
}
/** Path parts decoded once. An undecodable part, an empty part or a dot step matches no page. */
export function pathParts(path:string):string[]|null {
  if (path === '/') return [];
  if (!path.startsWith('/')) return null;
  const parts:string[] = [];
  for (const raw of path.slice(1).split('/')) {
    let part:string;try {part = decodeURIComponent(raw);} catch {return null;}
    if (!part || part === '.' || part === '..' || part.includes('/')) return null;
    parts.push(part);
  }
  return parts;
}
const allowed = (row:PageRow,name:string,value:string)=>{
  const rule = row.params?.[name];
  return !rule ? PART.test(value) : rule instanceof RegExp ? rule.test(value) : rule.includes(value);
};
function matchRow({row,parts}:Compiled,path:string[]) {
  const params:Record<string,string|string[]> = {};
  for (const [index,part] of parts.entries()) {
    if (part.kind === 'some' || part.kind === 'any') {
      const rest = path.slice(index);
      if ((part.kind === 'some' && !rest.length) || !rest.every(value=>allowed(row,part.name,value))) return null;
      if (rest.length) params[part.name] = rest;
      return params;
    }
    const value = path[index];
    if (value === undefined) return null;
    if (part.kind === 'word' ? value !== part.text : !allowed(row,part.name,value)) return null;
    if (part.kind === 'one') params[part.name] = value;
  }
  return path.length === parts.length ? params : null;
}
const before = (a:readonly number[],b:readonly number[])=>{
  for (let index = 0;index < Math.max(a.length,b.length);index++) {const left = a[index] ?? 4, right = b[index] ?? 4;if (left !== right) return left < right;}
  return false;
};
export type MatchedPage = Omit<PageRow,'params'> & Readonly<{params:PageAddress['params']}>;
/** The most specific row for a locale-free path: a fixed word beats [one], which beats [...some], which beats [[...any]]. */
export function createPageMatcher(rows:readonly PageRow[]) {
  const compiled = rows.map(compile);
  return (path:string):MatchedPage|null=>{
    const parts = pathParts(path);if (!parts) return null;
    let best:{entry:Compiled;params:Record<string,string|string[]>}|null = null;
    for (const entry of compiled) {
      const params = matchRow(entry,parts);
      if (params && (!best || before(entry.rank,best.entry.rank))) best = {entry,params};
    }
    return best ? Object.freeze({...best.entry.row,params:Object.freeze(best.params)}) : null;
  };
}
export const matchPage = createPageMatcher(PAGE_TABLE);
