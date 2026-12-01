'use client';
import { useEffect, useSyncExternalStore } from 'react';
import { Menu } from 'lucide-react';
import { Button } from '@beirut-time/ui/foundation';
import type { NavEntry, Role } from '@/registry-types';
import type { Locale } from '@/lib/i18n';
import { useAccessContext } from '@/shell/access-context';
import { useSession, useSessionState } from '@/features/identity/session';
import { request } from '@/lib/api/client';
import type { Session } from '@contracts/contracts-identity/accounts';
import type { OfficialBusiness } from '@contracts/contracts-identity/businesses';
import { navigationIcons, type NavigationDestination } from '@/shell/navigation-icon';
import { DestinationLink } from './destination';
import { SHELL_COPY } from './copy';
import { shellPath } from './path';
import { useChosenBusiness } from '@/shell/business-choice';
/** Account and settings live in the footer, never in the destination list. */
const FOOTER_IDS = ['account','settings'];
const DOCK_SIZE = 3;
function permitted(entries:NavEntry[],roles:readonly Role[]) {
  return entries.filter(entry=>!FOOTER_IDS.includes(entry.id) && entry.roles.some(role=>role === 'public' || roles.includes(role)));
}
/** Pages with no row of their own, and the row each one is part of. Where a
 * page names several, the first row the person has wins. A seller page has no
 * entry: the menu cannot tell a business from a private seller without reading
 * the profile, so it marks no row there. */
const PART_OF: readonly (readonly [string,string])[] = [['/care','/services'],['/passports','/watches'],['/questions','/watches'],['/reviews','/watches'],['/cancellations','/checkout'],['/seller/lifecycle','/seller/listings'],['/seller/payout-recipient','/seller/dashboard'],['/operations','/operations/dashboard'],['/help','/about'],['/sell','/operations/dashboard'],['/sell','/seller/listings'],['/sell','/seller/verification']];
const under = (path:string,address:string) => path === address || path.startsWith(`${address}/`);
/** The one row a page belongs to: its own address, else the most specific row
 * whose address it sits under, else the row it is part of. It returns the row
 * itself, so two rows that lead to the same address never both read as current. */
export function currentRow<Row extends {href:string}>(rows:readonly Row[],path:string):Row|undefined {
  const here = shellPath(path);
  const closest = (target:string) => rows.filter(row=>row.href === target || (row.href !== '/' && under(target,row.href))).sort((a,b)=>b.href.length - a.href.length)[0];
  const parents = PART_OF.filter(([address])=>under(here,address)).map(([,row])=>row);
  return closest(here) ?? parents.map(closest).find(row=>row !== undefined);
}
function iconFor(entry:NavEntry):NavigationDestination {return entry.id in navigationIcons ? entry.id as NavigationDestination : 'account';}
const GROUP_COPY = {
  en:{buying:'My buying',business:'My business',personal:'Personal',overview:'Overview',stock:'Stock',colleagues:'Colleagues',work:'Workshop intake',quotes:'Quotes',inbox:'Inbox',help:'Help',apply:'Apply to sell privately',sell:'Sell your watch'},
  ar:{buying:'مشترياتي',business:'نشاطي التجاري',personal:'شخصي',overview:'نظرة عامة',stock:'المخزون',colleagues:'الزملاء',work:'استلام الورشة',quotes:'عروض الأسعار',inbox:'الصندوق',help:'المساعدة',apply:'قدّم طلبًا للبيع الفردي',sell:'بِع ساعتك'},
} as const;
/** What the person buys with first: their notices, their buying and their reservations. */
const BUYING_FIRST = ['private-inbox','buyer-workspace','l08-checkout'];
export type NavigationRow = {key:string;href:string;label:string;icon:NavigationDestination};
export type NavigationGroup = {key:'operator'|'buying'|'business'|'selling'|'personal'|'market';label:string;rows:NavigationRow[]};
/** The grant of the business a dealer or brand member is working for: the one
 * the page selected when it is theirs, otherwise the first that makes them a
 * member. The session carries the id; the name comes from the public record. */
export function memberGrant(session:Session|null,selected:string|null = null) {
  const grants = session?.principal?.organization_grants?.filter(grant=>grant.roles.some(role=>role === 'dealer' || role === 'brand')) ?? [];
  return grants.find(grant=>grant.organization_id === selected) ?? grants[0] ?? null;
}
const businessNames = new Map<string,string>(), asking = new Set<string>(), nameListeners = new Set<()=>void>();
const subscribeNames = (run:()=>void)=>{nameListeners.add(run);return()=>{nameListeners.delete(run);};};
/** The name of the person's business, read once per business and shared by the
 * sidebar, the phone menu and the profile; null until it is known. Without a
 * business named by the page, it is the one last chosen on a business page. */
export function useBusinessName(selected:string|null = null):string|null {
  const chosen = useChosenBusiness();
  const id = memberGrant(useSession(),selected ?? chosen)?.organization_id ?? null;
  const name = useSyncExternalStore(subscribeNames,()=>id ? businessNames.get(id) ?? null : null,()=>null);
  useEffect(()=>{
    if (!id || businessNames.has(id) || asking.has(id)) return;
    asking.add(id);
    void request<Pick<OfficialBusiness,'public_name'>>(`/api/web/v1/identity/v1/businesses/${encodeURIComponent(id)}`)
      .then(business=>{const known = typeof business.public_name === 'string' ? business.public_name.trim() : '';if (known) {businessNames.set(id,known);nameListeners.forEach(run=>run());}})
      .catch(()=>{/* The group keeps its plain heading. */})
      .finally(()=>asking.delete(id));
  },[id]);
  return name;
}
/** The sidebar by role: Operations first for operators, then My buying for
 * everyone signed in, My business for dealer and brand members, Selling once
 * the person may sell (one Apply to sell privately row before that), Personal
 * for business accounts, and the marketplace with Help for everyone. A guest,
 * once the session has answered, also finds Sell your watch there. */
export function navigationGroups(entries:NavEntry[],roles:readonly Role[],locale:Locale,business:string|null,guest = false):NavigationGroup[] {
  const t = SHELL_COPY[locale], c = GROUP_COPY[locale], has = (role:Role)=>roles.includes(role);
  const member = has('dealer') || has('brand'), seller = has('private_seller'), signedIn = roles.some(role=>role !== 'public');
  const allowed = permitted(entries,roles), used = new Set<string>();
  const take = (list:NavEntry[]):NavigationRow[] => list.filter(entry=>!used.has(entry.id)).map(entry=>{used.add(entry.id);return {key:entry.id,href:entry.href,label:entry.label[locale],icon:iconFor(entry)};});
  const operator = take(allowed.filter(entry=>entry.area === 'operator'));
  const buying = take(BUYING_FIRST.flatMap(id=>allowed.filter(entry=>entry.id === id)));
  let workspace:NavigationRow[] = [];
  if (member) {
    const quotes = has('brand') ? 'brand-quotes' : 'repair-quotes';
    ['seller-dashboard','seller-listings','business-intake',quotes].forEach(id=>used.add(id));
    workspace = [
      {key:'business-overview',href:'/seller/dashboard',label:c.overview,icon:'seller-dashboard'},
      {key:'business-stock',href:'/seller/listings',label:c.stock,icon:'seller-listings'},
      {key:'business-colleagues',href:'/business/membership',label:c.colleagues,icon:'account'},
      {key:'business-work',href:'/business-intake',label:c.work,icon:'business-intake'},
      {key:'business-quotes',href:`/${quotes}`,label:c.quotes,icon:quotes},
      {key:'business-inbox',href:'/inbox',label:c.inbox,icon:'private-inbox'},
    ];
  }
  const apply:NavigationRow[] = signedIn && !seller && allowed.some(entry=>entry.id === 'private-verification') ? [{key:'apply-to-sell',href:'/seller/verification',label:c.apply,icon:'private-verification'}] : [];
  if (apply.length) used.add('private-verification');
  const selling = seller || member ? take(allowed.filter(entry=>entry.area === 'seller')) : [];
  const personal = [...take(allowed.filter(entry=>entry.area === 'account')),...apply];
  const sell:NavigationRow[] = guest ? [{key:'sell-your-watch',href:'/sell',label:c.sell,icon:'seller-listings'}] : [];
  const market = [...take(allowed.filter(entry=>entry.area === 'storefront')),...sell,{key:'help',href:'/help',label:c.help,icon:'about'} satisfies NavigationRow];
  const groups:NavigationGroup[] = [
    {key:'operator',label:t.operations,rows:operator},
    {key:'buying',label:c.buying,rows:member ? buying : [...buying,...personal]},
    {key:'business',label:business ?? c.business,rows:workspace},
    {key:'selling',label:t.selling,rows:selling},
    {key:'personal',label:c.personal,rows:member ? personal : []},
    {key:'market',label:t.market,rows:market},
  ];
  return groups.filter(group=>group.rows.length);
}
export function ShellNavigation({entries,locale,path}: {entries:NavEntry[];locale:Locale;path:string}) {
  const access = useAccessContext(), t = SHELL_COPY[locale], business = useBusinessName(), guest = useSessionState() === 'signed-out';
  const groups = navigationGroups(entries,access.roles,locale,business,guest), current = currentRow(groups.flatMap(group=>group.rows),path);
  return <nav className="bt-shell-navigation" aria-label={t.navigation} data-bt-glance="">{groups.map(group=><section key={group.key} className="bt-navigation-group" aria-label={group.label} data-group={group.key}><h2 className="bt-navigation-heading">{group.key === 'business' ? <bdi>{group.label}</bdi> : group.label}</h2><div className="bt-navigation-rows">{group.rows.map(row=><DestinationLink key={row.key} href={`/${locale}${row.href}`} label={row.label} icon={row.icon} active={current === row} path={path}/>)}</div></section>)}</nav>;
}
/** The phone's collapsed navigation: the first permitted dock destinations and
 * one control that opens the full rail in the drawer. The bare address only
 * waits for the person's landing page, so there the dock marks nothing, and no
 * mark appears on Menu only to move when the landing opens. */
export function ShellDock({entries,locale,path,open,onMenu}: {entries:NavEntry[];locale:Locale;path:string;open:boolean;onMenu:(button:HTMLButtonElement)=>void}) {
  const access = useAccessContext(), t = SHELL_COPY[locale], allowed = permitted(entries,access.roles), here = currentRow(allowed,path);
  const shown = allowed.filter(entry=>entry.bottom).slice(0,DOCK_SIZE), landing = shellPath(path) === '/';
  // One shortcut at most, found by address: the page's row may be one that only the full list draws.
  const tab = open ? undefined : shown.find(entry=>entry.href === here?.href), menu = !tab && !landing;
  return <nav className="bt-shell-dock" aria-label={t.shortcuts}>
    {shown.map(entry=><DestinationLink key={entry.id} href={`/${locale}${entry.href}`} label={entry.label[locale]} icon={iconFor(entry)} active={tab === entry} path={path} appearance="dock"/>)}
    <Button variant="ghost" className={menu ? 'bt-destination bt-destination-dock bt-shell-dock-menu bt-shell-dock-menu-current' : 'bt-destination bt-destination-dock bt-shell-dock-menu'} aria-haspopup="dialog" aria-expanded={open} onClick={event=>onMenu(event.currentTarget)}>
      <span className="bt-nav-icon" aria-hidden="true" data-active={menu ? '' : undefined}><Menu className="bt-nav-glyph" aria-hidden="true"/></span><span className="bt-destination-label">{t.more}</span>
    </Button>
  </nav>;
}
