'use client';
import { Menu } from 'lucide-react';
import { Button } from '@beirut-time/ui/foundation';
import type { Area, NavEntry, Role } from '@/registry-types';
import type { Locale } from '@/lib/i18n';
import { useAccessContext } from '@/shell/access-context';
import { navigationIcons, type NavigationDestination } from '@/shell/navigation-icon';
import { DestinationLink } from './destination';
import { SHELL_COPY } from './copy';
import { shellPath } from './path';
const AREAS:Area[] = ['storefront','account','seller','operator'];
/** Account and settings live in the footer, never in the destination list. */
const FOOTER_IDS = ['account','settings'];
const DOCK_SIZE = 3;
function permitted(entries:NavEntry[],roles:readonly Role[]) {
  return entries.filter(entry=>!FOOTER_IDS.includes(entry.id) && entry.roles.some(role=>role === 'public' || roles.includes(role)));
}
/** The row a page belongs to: its own address, or the most specific row whose
 * address it sits under, so a watch's page keeps Watches current. */
export function currentHref(entries:NavEntry[],path:string):string|undefined {
  const here = shellPath(path);
  return entries.filter(entry=>entry.href === here || (entry.href !== '/' && here.startsWith(`${entry.href}/`))).sort((a,b)=>b.href.length - a.href.length)[0]?.href;
}
function iconFor(entry:NavEntry):NavigationDestination {return entry.id in navigationIcons ? entry.id as NavigationDestination : 'account';}
export function ShellNavigation({entries,locale,path}: {entries:NavEntry[];locale:Locale;path:string}) {
  const access = useAccessContext(), t = SHELL_COPY[locale];
  const labels = {storefront:t.market,account:t.account,seller:t.selling,operator:t.operations};
  const allowed = permitted(entries,access.roles), current = currentHref(allowed,path);
  return <nav className="bt-shell-navigation" aria-label={t.navigation} data-bt-glance="">{AREAS.map(area=>{
    const visible = allowed.filter(entry=>entry.area === area);
    return visible.length ? <section key={area} className="bt-navigation-group" aria-label={labels[area]}><h2 className="bt-navigation-heading">{labels[area]}</h2><div className="bt-navigation-rows">{visible.map(entry=><DestinationLink key={entry.id} href={`/${locale}${entry.href}`} label={entry.label[locale]} icon={iconFor(entry)} active={current === entry.href} path={path}/>)}</div></section> : null;
  })}</nav>;
}
/** The phone's collapsed navigation: the first permitted dock destinations and
 * one control that opens the full rail in the drawer. The bare address only
 * waits for the person's landing page, so there the dock marks nothing, and no
 * mark appears on Menu only to move when the landing opens. */
export function ShellDock({entries,locale,path,open,onMenu}: {entries:NavEntry[];locale:Locale;path:string;open:boolean;onMenu:(button:HTMLButtonElement)=>void}) {
  const access = useAccessContext(), t = SHELL_COPY[locale], allowed = permitted(entries,access.roles), here = currentHref(allowed,path);
  const shown = allowed.filter(entry=>entry.bottom).slice(0,DOCK_SIZE), landing = shellPath(path) === '/';
  const tab = open ? undefined : shown.find(entry=>entry.href === here)?.href, menu = !tab && !landing;
  return <nav className="bt-shell-dock" aria-label={t.shortcuts}>
    {shown.map(entry=><DestinationLink key={entry.id} href={`/${locale}${entry.href}`} label={entry.label[locale]} icon={iconFor(entry)} active={tab === entry.href} path={path} appearance="dock"/>)}
    <Button variant="ghost" className={menu ? 'bt-destination bt-destination-dock bt-shell-dock-menu bt-shell-dock-menu-current' : 'bt-destination bt-destination-dock bt-shell-dock-menu'} aria-haspopup="dialog" aria-expanded={open} onClick={event=>onMenu(event.currentTarget)}>
      <span className="bt-nav-icon" aria-hidden="true" data-active={menu ? '' : undefined}><Menu className="bt-nav-glyph" aria-hidden="true"/></span><span className="bt-destination-label">{t.more}</span>
    </Button>
  </nav>;
}
