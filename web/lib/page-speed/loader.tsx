'use client';
import { useEffect, useState, type ComponentType } from 'react';

/** Load deferred code, and when it cannot arrive (the connection dropped first) try again once the connection returns.
 * A failure never reaches the page, so losing the connection before this code arrives cannot take the page down. */
export function loadWhenOnline<T>(load:()=>Promise<T>, ready:(value:T)=>void, target:Pick<EventTarget,'addEventListener'|'removeEventListener'>) {
  let live = true;
  const attempt = ()=>{load().then(value=>{if (live) ready(value);},()=>{if (live) target.addEventListener('online',attempt,{once:true});});};
  attempt();
  return ()=>{live = false;target.removeEventListener('online',attempt);};
}

/** The warming controller/table is not part of a page's first-frame work, so its code arrives after the page has started. */
export function PageWarmingLoader() {
  const [Mount,setMount] = useState<ComponentType|null>(null);
  useEffect(()=>loadWhenOnline(()=>import('./mount'),module=>setMount(()=>module.PageWarmingMount),window),[]);
  return Mount ? <Mount/> : null;
}
