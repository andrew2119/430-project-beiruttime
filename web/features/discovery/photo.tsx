'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Button, Dialog, DialogContent, ImageFrame, Segmented, formatNumber } from '@beirut-time/ui/foundation';
import type { Photo } from '@contracts/contracts-catalog/discovery';
import { useLocale } from '@/shell/locale-context';
import { fill } from './url-state';
import en from './en.json';
import ar from './ar.json';

const digits=(value:number,locale:'en'|'ar')=>formatNumber(value,locale);

export function publicImageURL(url: string): string | null {
  // Public media is same-origin; never render an arbitrary/private evidence URL.
  if(!/^\/(?:demo\/watches\/[A-Za-z0-9_./-]+|api\/(?:web|mobile)\/v1\/catalog\/v1\/listings\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+)$/.test(url)||/[\\\s]/.test(url)||url.includes('..')||url.includes('?')||url.includes('#')||url.includes('%')) return null;
  return url;
}
/**
 * The photographer and licence inside a public photo's credit line. The catalog
 * joins the credit, source address, licence, licence address and changes with
 * " · ", leaving out empty parts, so the author is the first part and the
 * licence is the first later part that is not an address.
 */
export function photoCredit(credit:string|null|undefined):{author:string;licence:string|null}|null {
  const parts=(credit??'').split(' · ').map(part=>part.trim()).filter(Boolean);
  const author=parts[0]?.replace(/^(?:photo(?:graph)?(?:\s+by)?\s*:?\s*)/i,'').trim();
  if(!author)return null;
  return {author,licence:parts.slice(1).find(part=>!/^https?:\/\//i.test(part))??null};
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
/** The hero frame keeps one 4:3 room; the enlarged view fits the whole photo inside it. */
const FRAME={width:1200,height:900};
function Frame({photo,fallback,priority=false}:{photo:Photo|null;fallback:string;priority?:boolean}) {
  const locale=useLocale(),t=locale==='ar'?ar:en;
  const source=photo?publicImageURL(photo.url):null;
  const alt=photo?(locale==='ar'&&photo.alt_ar?photo.alt_ar:photo.alt):fallback;
  return <ImageFrame key={photo?.id??'none'} src={source} alt={alt} width={FRAME.width} height={FRAME.height} priority={priority} placeholder={<span className="discovery-frame-note">{photo&&source?'':photo?t.photoUnavailable:fallback}</span>} fallback={<span className="discovery-frame-note">{t.photoUnavailable}</span>}/>;
}
export function Gallery({photos,title,unavailable=false}:{photos:Photo[];title:string;unavailable?:boolean}) {
  const locale=useLocale(),t=locale==='ar'?ar:en, [selected,setSelected]=useState(0), [open,setOpen]=useState(false);
  const current=Math.min(selected,Math.max(0,photos.length-1));
  const photo=photos[current]??null;
  const credit=photoCredit(photo?.credit);
  // A credit whose author part already names the licence shows it once.
  const creditLine=credit?(credit.licence&&credit.author.includes(credit.licence)?t.creditPlain.replace('{author}',credit.author):t.credit.replace('{author}',credit.author).replace('{licence}',credit.licence??t.licenceUnstated)):'';
  const fallback=unavailable?t.photoUnavailable:t.noPhoto;
  const picker=photos.length>1?<Segmented className="discovery-photo-picker" label={t.choosePhoto} value={photo?.id??null} locale={locale} onValueChange={value=>{const index=photos.findIndex(item=>item.id===value);if(index>=0)setSelected(index);}}
    options={photos.map((item,index)=>({value:item.id,label:<bdi>{digits(index+1,locale)}</bdi>,'aria-label':fill(t.photoNumber,{index:digits(index+1,locale),count:digits(photos.length,locale)})}))}/>:null;
  return <section className="discovery-gallery" aria-label={t.photo}>
    <div className="discovery-hero-frame"><Frame photo={photo} fallback={fallback} priority/></div>
    {(photo||picker)&&<div className="discovery-gallery-tools">{picker}{photo&&<Button variant="outline" size="sm" raised className="discovery-hero-photo" onClick={()=>setOpen(true)}>{t.zoom}</Button>}</div>}
    {credit&&<p className="discovery-help discovery-credit"><span>{creditLine}</span> <Link className="discovery-text-link" href={`/${locale}/image-credits`}>{t.imageCreditsLink}</Link></p>}
    <Dialog open={open&&!!photo} onOpenChange={setOpen}>
      <DialogContent size="wide" className="discovery-zoom" title={title} description={credit?creditLine:undefined} closeLabel={t.close}>
        <div className="discovery-zoom-frame"><Frame photo={photo} fallback={fallback} priority/></div>
        {picker}
      </DialogContent>
    </Dialog>
  </section>;
}
