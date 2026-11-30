'use client';
import { ButtonLink } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { afterCopy } from './after-copy';
import { RECORDS } from './after-shared';
import type { Session } from './gate';

const SELLERS=['private_seller','dealer','brand'];
export function OrderLinks({session}:{session:Session}) {
  const locale=useLocale(),a=afterCopy[locale],roles:readonly string[]=session.principal.roles;
  // Business staff who may read the records reach payouts without a seller role of their own.
  const records=session.principal.organization_grants.some(grant=>grant.permissions.some(value=>RECORDS.includes(value)));
  const links=[
    {href:'/deliveries',label:a.deliveries,shown:true},
    {href:'/returns',label:a.returns,shown:true},
    {href:'/receipts',label:a.receipts,shown:true},
    {href:'/refunds',label:a.refunds,shown:(roles.includes('buyer')||roles.includes('operator'))&&!session.principal.actor.organization_id},
    {href:'/business/job-changes',label:a.jobChanges,shown:true},
    {href:'/seller/payouts',label:a.payouts,shown:records||roles.some(role=>SELLERS.includes(role))},
  ];
  return <nav className="orders-links" aria-label={a.orderLinks}>
    {links.filter(link=>link.shown).map(link=><ButtonLink key={link.href} raised variant="outline" href={`/${locale}${link.href}`}>{link.label}</ButtonLink>)}
  </nav>;
}
