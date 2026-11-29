'use client';
import { useEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogContent, ScrollRegion, Segmented } from '@beirut-time/ui/foundation';
import type { Photo } from '@contracts/contracts-catalog/discovery';
import { useLocale } from '@/shell/locale-context';
import { fill } from './url-state';
import en from './en.json';
import ar from './ar.json';

const digits=(value:number,locale:'en'|'ar')=>new Intl.NumberFormat(locale==='ar'?'ar-LB':'en-US').format(value);

export function publicImageURL(url: string): string | null {
  // Public media is same-origin; never render an arbitrary/private evidence URL.
  if(!/^\/(?:demo\/watches\/[A-Za-z0-9_./-]+|api\/(?:web|mobile)\/v1\/catalog\/v1\/listings\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+)$/.test(url)||/[\\\s]/.test(url)||url.includes('..')||url.includes('?')||url.includes('#')||url.includes('%')) return null;
  return url;
}
export function PublicPhoto({photo,fallback,eager=false}:{photo:Photo|null;fallback:string;eager?:boolean}) {
  const locale=useLocale(),t=locale==='ar'?ar:en;
  const [failed,setFailed]=useState(false), [decoded,setDecoded]=useState(false),[attempt,setAttempt]=useState(0);
  const url=photo&&publicImageURL(photo.url);
  useEffect(()=>{
    if(!failed||!url||attempt>=2)return;
    // Shed-load/media failures get two bounded, jittered rereads, not
    // an invented missing-photo state or an unbounded background retry loop.
    const timer=setTimeout(()=>{setFailed(false);setDecoded(false);setAttempt(value=>value+1);},350+attempt*400+Math.random()*250);
    return ()=>clearTimeout(timer);
  },[failed,url,attempt]);
  const state=!photo?'missing':!url||failed?'unavailable':decoded?'ready':'loading';
  return <div className="discovery-photo" data-decoded={decoded} data-has-photo={!!photo} data-photo-state={state} aria-busy={state==='loading'}>
    {url&&!failed?/* Reserve aspect before fetch, reveal only decoded pixels. */
      /* eslint-disable-next-line @next/next/no-img-element -- Public media already has a bounded, same-origin source policy. */
      <img key={attempt} src={url} alt={locale==='ar'&&photo!.alt_ar?photo!.alt_ar:photo!.alt} loading={eager?'eager':'lazy'} decoding="async" onLoad={event=>{const image=event.currentTarget;void image.decode().then(()=>{if(image.isConnected)setDecoded(true);},()=>{if(image.isConnected)setFailed(true);});}} onError={()=>setFailed(true)}/>:<span>{photo?t.photoUnavailable:fallback}</span>}
  </div>;
}
export function Gallery({photos,unavailable=false}:{photos:Photo[];unavailable?:boolean}) {
  const locale=useLocale(),t=locale==='ar'?ar:en, [selected,setSelected]=useState(0), [open,setOpen]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null), zoom=useRef<HTMLDivElement>(null);
  const current=Math.min(selected,Math.max(0,photos.length-1));
  const photo=photos[current]??null;
  const count=photos.length;
  const number=(index:number)=>fill(t.photoNumber,{index:digits(index+1,locale),count:digits(count,locale)});
  const choices=photos.map((item,index)=>({value:String(index),label:<PublicPhoto photo={item} fallback={t.noPhoto}/>,'aria-label':number(index)}));
  const choose=(value:string)=>setSelected(Number(value));
  return <section className="discovery-gallery" aria-label={t.photo}>
    <div className="discovery-hero-photo"><PublicPhoto key={photo?.id} photo={photo} fallback={unavailable?t.photoUnavailable:t.noPhoto} eager/>
      {photo&&<div className="discovery-zoom-control"><Button ref={trigger} variant="outline" size="sm" aria-haspopup="dialog" aria-expanded={open} onClick={()=>setOpen(true)}>{t.zoom}</Button></div>}
    </div>
    {count>1&&<Segmented className="discovery-thumbnails" label={t.choosePhoto} value={String(current)} onValueChange={choose} options={choices} locale={locale}/>}
    {photo?.credit&&<p className="discovery-help">{photo.credit}</p>}
    <Dialog open={open} onOpenChange={setOpen}><DialogContent size="wide" className="discovery-zoom" title={count>1?number(current):t.zoom} closeLabel={t.close}
      onCloseAutoFocus={event=>{event.preventDefault();trigger.current?.focus({preventScroll:true});}}
      onOpenAutoFocus={()=>{requestAnimationFrame(()=>{const el=zoom.current?.querySelector<HTMLElement>('.bt-scroll-region');if(el)el.scrollTo({left:(el.scrollWidth-el.clientWidth)/2*(locale==='ar'?-1:1),top:(el.scrollHeight-el.clientHeight)/2});});}}>
      <div ref={zoom} className="discovery-zoom-scroll"><ScrollRegion axis="both" label={t.photo}><PublicPhoto key={photo?.id} photo={photo} fallback={t.noPhoto} eager/></ScrollRegion></div>
      {count>1&&<Segmented className="discovery-thumbnails" label={t.choosePhoto} value={String(current)} onValueChange={choose} options={choices} locale={locale}/>}
    </DialogContent></Dialog>
  </section>;
}
