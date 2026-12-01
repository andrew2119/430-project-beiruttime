'use client';
import { useQuery } from '@tanstack/react-query';
import { ButtonLink, Card, CardHead, RowSkeleton, State } from '@beirut-time/ui/foundation';
import { ShoppingBag, WifiOff } from 'lucide-react';
import type { SlotContext } from '@/registry-types';
import { buyNowApi } from './api';
import { copy, uuid } from './copy';
// Watch detail supplies its listing id; Orders resolves the single immutable physical fence.
export default function BuyNowSlot({locale,resourceId}:SlotContext){
  const t=copy(locale);
  const current=useQuery({queryKey:['l08-listing-availability',resourceId],queryFn:({signal})=>buyNowApi.listingAvailability(resourceId!,signal),enabled:!!resourceId&&uuid.test(resourceId),retry:false});
  if(!resourceId||!uuid.test(resourceId))return null;
  return <Card as="section" className="checkout-slot"><CardHead title={t.eyebrow} icon={ShoppingBag}/>{current.isPending&&current.fetchStatus==='paused'?<State icon={WifiOff} headingLevel={3} title={t.waitingConnection}/>:current.isPending?<div role="status" aria-label={t.loading}><RowSkeleton media="none"/><RowSkeleton media="none"/></div>:current.error?<State title={t.unavailable} kind="error"/>:<p>{current.data?.sale_mode!=='fixed'?t.auction:t[current.data.status]}</p>}{current.data?.status==='available'&&current.data.sale_mode==='fixed'&&<ButtonLink raised size="sm" href={`/${locale}/checkout?listing_id=${encodeURIComponent(current.data.listing_id)}`}>{t.title}</ButtonLink>}</Card>;
}
