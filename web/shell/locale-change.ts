import type {Locale} from '@beirut-time/i18n';
import {prefersReducedMotion,readMotionToken} from '@beirut-time/ui/motion';
import {localizePath,stripLocale} from './paths';
/** The shell sends this once a new language's server copy has merged in. */
export const LOCALE_SETTLED='bt:locale-settled';
/** The old language never holds the screen longer than this while copy loads. */
const SETTLE_LIMIT=900;
/** Marks the document while one crossfade runs; the theme and the language share it. */
const CROSSFADE='data-bt-theme-transition';
type Crossfade={finished:Promise<void>};
type CrossfadeView=Pick<Window,'setTimeout'|'clearTimeout'|'addEventListener'|'removeEventListener'>&{document:Document&{startViewTransition?:(update:()=>Promise<void>)=>Crossfade}};
function settled(view:CrossfadeView,next:Locale):Promise<void>{
  return new Promise(resolve=>{
    const done=()=>{view.clearTimeout(timer);view.removeEventListener(LOCALE_SETTLED,hear);resolve();};
    const hear=(event:Event)=>{if((event as CustomEvent<Locale>).detail===next)done();};
    const timer=view.setTimeout(()=>{(globalThis as unknown as {__btDiag?:unknown[]}).__btDiag?.push({k:'settle-timer',t:Math.round(performance.now())});done();},SETTLE_LIMIT);
    view.addEventListener(LOCALE_SETTLED,hear);
  });
}
/** Every language switch is one document crossfade on the theme's pacing: the
 * current language holds still until the next one is mirrored and filled in,
 * then the two blend, with nothing moving. The first switch after a load runs
 * the same way as every later one. A crossfade already under way carries the
 * switch itself, so two never nest; reduced motion, or no snapshot support,
 * switches in place, and so does a view with no document to snapshot. */
/** Keeps the page's scroll through a language change. While the new copy loads the
 * page can briefly be shorter, and a browser without scroll anchoring then leaves
 * the reader higher up; once the copy settles the old place is taken back as far as
 * the page reaches, unless the reader has scrolled for themselves in between. */
function holdScroll(next:Locale,view:CrossfadeView):void{
  const main=view.document.querySelector?.('main');
  if(!main||main.scrollTop===0)return;
  const top=main.scrollTop;
  let moved=false;
  const reader=()=>{moved=true;};
  const acts=['wheel','touchstart','keydown','pointerdown'] as const;
  for(const act of acts)view.document.addEventListener(act,reader,{capture:true,passive:true});
  void settled(view,next).then(()=>{
    for(const act of acts)view.document.removeEventListener(act,reader,{capture:true});
    (globalThis as unknown as {__btDiag?:unknown[]}).__btDiag?.push({k:'restore',t:Math.round(performance.now()),want:top,top:main.scrollTop,reach:main.scrollHeight-main.clientHeight,moved});
    if(!moved&&main.isConnected&&main.scrollTop!==top)main.scrollTo({top,behavior:'instant'});
  });
}
export function crossfadeLocale(next:Locale,update:()=>void,view:CrossfadeView=window):void{
  const doc=view?.document,root=doc?.documentElement;
  if(doc)holdScroll(next,view);
  if(!doc||!root||root.hasAttribute(CROSSFADE)||typeof doc.startViewTransition!=='function'||prefersReducedMotion()||!readMotionToken('--bt-locale-fade')){update();return;}
  root.setAttribute(CROSSFADE,'');
  try{
    const transition=doc.startViewTransition(async()=>{const ready=settled(view,next);update();await ready;});
    void transition.finished.catch(()=>{}).finally(()=>root.removeAttribute(CROSSFADE));
  }catch{
    root.removeAttribute(CROSSFADE);
    update();
  }
}
type Browser={location:{pathname:string;search:string;hash:string;origin:string};history:{replaceState(data:unknown,unused:string,url:string):void};document:{cookie:string;documentElement:{lang:string;dir:string}}};
export function applyLocale(next:Locale,browser:Browser=window){
  browser.document.cookie=`bt-locale=${next}; Path=/; Max-Age=31536000; SameSite=Lax`;
  browser.document.documentElement.lang=next;
  browser.document.documentElement.dir=next==='ar'?'rtl':'ltr';
  // Change the address without navigation, refresh, form serialization or private storage.
  browser.history.replaceState(null,'',localizePath(browser.location.pathname,next)+browser.location.search+browser.location.hash);
}
export function localeForLink(href:string,current:{origin:string;pathname:string}):Locale|null {
  try{
    const destination=new URL(href,current.origin);
    const locale=/^\/(en|ar)(?:\/|$)/.exec(destination.pathname)?.[1];
    return destination.origin===current.origin&&stripLocale(destination.pathname)===stripLocale(current.pathname)&&(locale==='en'||locale==='ar')?locale:null;
  }catch{return null;}
}
export function captureLocaleLink(event:MouseEvent,change:(locale:Locale)=>void,current:{origin:string;pathname:string}=window.location){
  if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
  const anchor=event.target instanceof Element?event.target.closest<HTMLAnchorElement>('a.locale-control'):null;
  if(!anchor)return;
  const next=localeForLink(anchor.href,current);
  if(!next)return;
  event.preventDefault();event.stopImmediatePropagation();change(next);
}
