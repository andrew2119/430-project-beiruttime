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
// The auction result has its own place beside the live panel, and stays there after the sale has closed.
const RESULT='l13-auction-winner';
/** The buy box always says where buying is explained, in the reader's language. */
const HOW={en:'How buying works',ar:'كيف يتم الشراء'} as const;
// Questions stay open on every published watch; the other blocks sell it, so they need an available one.
const ALWAYS='l18-watch-ask';
// Keeps the registry's order, whichever bundle arrives first.
const merged=(held:LoadedSlot[],arrived:LoadedSlot[])=>entries.flatMap((entry):LoadedSlot[]=>{const row=arrived.find(item=>item.id===entry.id)??held.find(item=>item.id===entry.id);return row?[row]:[];});
// Mount only after the parent has a current public listing. Optional modules own
// authorization/commands; an access rotation remounts private controls.
export function WatchSlots({id,locale,outcome=false,sellable=false}:{id:string;locale:Locale;outcome?:boolean;sellable?:boolean}) {
  const t=locale==='ar'?ar:en,access=useAccessContext();
  // Reads the watch page's own cached answer: an auction never offers Buy Now, so its block is left out.
  const watch=useQuery({queryKey:['discovery','public','watch',id],queryFn:({signal})=>discoveryApi.detail(id,signal),enabled:false});
  const wanted=entries.filter(entry=>outcome?entry.id===RESULT:entry.id!==RESULT&&(sellable||entry.id===ALWAYS));
  const [loaded,setLoaded]=useState<LoadedSlot[]>([]);
  useEffect(()=>{
    let disposed=false;
    // The block each place shows whatever the sale state; it never waits for a selling block.
    void loadWatchSlots(entries.filter(entry=>entry.id===(outcome?RESULT:ALWAYS))).then(arrived=>{if(!disposed)setLoaded(held=>merged(held,arrived));});
    return ()=>{disposed=true;};
  },[outcome]);
  useEffect(()=>{
    let disposed=false;
    // A watch that cannot be bought loads no selling block.
    void loadWatchSlots(entries.filter(entry=>!outcome&&sellable&&entry.id!==RESULT&&entry.id!==ALWAYS)).then(arrived=>{if(!disposed)setLoaded(held=>merged(held,arrived));});
    return ()=>{disposed=true;};
  },[outcome,sellable]);
  const shown=(slotId:string)=>wanted.some(entry=>entry.id===slotId)&&!(slotId==='l08-buy-now'&&watch.data?.sale_mode==='auction');
  // The announcement is about the sale controls, so the questions link is not waited for.
  const waiting=!outcome&&wanted.some(entry=>entry.id!==ALWAYS&&!loaded.some(row=>row.id===entry.id));
  // The buy box says where buying is explained; a watch that cannot be bought has no buy box.
  const how=outcome||!sellable||waiting?null:<p className="discovery-help"><Link href={`/${locale}/help#help-buyer`}>{HOW[locale]}</Link></p>;
  return <>{loaded.filter(({id:slotId})=>shown(slotId)).map(({id:slotId,component:Slot})=>Slot?<SlotBoundary key={slotMountKey(slotId,access.fingerprint)} fallback={t.slotUnavailable}><Slot locale={locale} resourceId={id} accessFingerprint={access.fingerprint??undefined}/></SlotBoundary>:<p className="notice" key={slotId}>{t.slotUnavailable}</p>)}{waiting&&<p role="status" className="discovery-help">{t.slotLoading}</p>}{how}</>;
}
