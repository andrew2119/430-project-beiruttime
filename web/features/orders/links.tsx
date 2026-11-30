'use client';
import { ButtonLink } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { afterCopy } from './after-copy';
import type { Session } from './gate';

export function OrderLinks({session}:{session:Session}) {
  const locale=useLocale(),a=afterCopy[locale],roles:readonly string[]=session.principal.roles;
  const links=[
    {href:'/receipts',label:a.receipts,shown:true},
    {href:'/refunds',label:a.refunds,shown:roles.includes('buyer')&&!session.principal.actor.organization_id},
  ];
  return <nav className="orders-links" aria-label={a.orderLinks}>
    {links.filter(link=>link.shown).map(link=><ButtonLink key={link.href} raised variant="outline" href={`/${locale}${link.href}`}>{link.label}</ButtonLink>)}
  </nav>;
}
