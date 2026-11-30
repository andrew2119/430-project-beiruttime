'use client';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { slotsFor } from '@/registry-loader';
import { useAccessContext } from '@/shell/access-context';
import type { Locale } from '@beirut-time/i18n';
import { SlotBoundary } from './slot-boundary';
import en from './en.json';
import ar from './ar.json';
import { loadWatchSlots, slotMountKey, type LoadedSlot } from './slot-loader';
import { discoveryApi } from './api';
const entries=slotsFor('watch.detail');
const RESULT='l13-auction-winner';
/** The buy box always says where buying is explained, in the reader's language. */
const HOW={en:'How buying works',ar:'كيف يتم الشراء'} as const;
// Mount only after the parent has a current public, available listing. Optional
// modules own authorization/commands; an access rotation remounts private controls.
export function WatchSlots({id,locale,outcome=false}:{id:string;locale:Locale;outcome?:boolean}) {
  const t=locale==='ar'?ar:en,access=useAccessContext();
  // Reads the watch page's own cached answer: an auction never offers Buy Now, so its block is left out.
  const watch=useQuery({queryKey:['discovery','public','watch',id],queryFn:({signal})=>discoveryApi.detail(id,signal),enabled:false});
  // The auction result has its own place beside the live panel, and stays there after the sale has closed.
  const shown=(slotId:string)=>(slotId===RESULT)===outcome&&!(slotId==='l08-buy-now'&&watch.data?.sale_mode==='auction');
  const [loaded,setLoaded]=useState<LoadedSlot[]|null>(entries.length?null:[]);
  useEffect(()=>{
    let disposed=false;
    // Each of the two places on the page loads only the blocks it shows.
    void loadWatchSlots(entries.filter(entry=>(entry.id===RESULT)===outcome)).then(result=>{if(!disposed)setLoaded(result);});
    return ()=>{disposed=true;};
  },[outcome]);
  if(!loaded)return outcome?null:<p role="status" className="discovery-help">{t.slotLoading}</p>;
  const how=outcome?null:<p className="discovery-help"><Link href={`/${locale}/help#help-buyer`}>{HOW[locale]}</Link></p>;
  return <>{loaded.filter(({id:slotId})=>shown(slotId)).map(({id:slotId,component:Slot})=>Slot?<SlotBoundary key={slotMountKey(slotId,access.fingerprint)} fallback={t.slotUnavailable}><Slot locale={locale} resourceId={id} accessFingerprint={access.fingerprint??undefined}/></SlotBoundary>:<p className="notice" key={slotId}>{t.slotUnavailable}</p>)}{how}</>;
}
