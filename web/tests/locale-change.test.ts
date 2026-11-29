import {afterEach,describe,expect,it,vi} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {LocaleContext,useLocale} from '@/shell/locale-context';
import {LOCALE_SETTLED,applyLocale,captureLocaleLink,crossfadeLocale,localeForLink} from '@/shell/locale-change';
import {stripLocale} from '@/shell/paths';
afterEach(()=>vi.unstubAllGlobals());
function LocaleProbe(){return createElement('p',null,useLocale('ar'));}
it('keeps the supplied initial locale when a consumer is rendered outside the provider',()=>expect(renderToStaticMarkup(createElement(LocaleProbe))).toContain('ar'));
it('prefers the live locale context over an old initial server prop',()=>expect(renderToStaticMarkup(createElement(LocaleContext,{value:'en'},createElement(LocaleProbe)))).toContain('en'));
it('changes language in place without serializing any form, private file or operation state',()=>{
 const replaceState=vi.fn();
 const browser={location:{origin:'http://localhost',pathname:'/en/seller/auctions',search:'?filter=%D8%B3&draft=own-reference',hash:'#reserve'},history:{replaceState},document:{cookie:'',documentElement:{lang:'en',dir:'ltr'}}};
 const memory={reserve:'٤٥٠٠٫٢٥',password:'private-fixture',file:new Uint8Array([1,2]),operation:{key:'same-operation'}};
 const file=memory.file,operation=memory.operation;
 applyLocale('ar',browser);
 expect(browser.document.documentElement).toEqual({lang:'ar',dir:'rtl'});expect(browser.document.cookie).toContain('bt-locale=ar');
 expect(replaceState).toHaveBeenCalledWith(null,'','/ar/seller/auctions?filter=%D8%B3&draft=own-reference#reserve');
 expect(JSON.stringify(replaceState.mock.calls)).not.toContain('private-fixture');
 expect(memory.file).toBe(file);expect(memory.operation).toBe(operation);expect(memory.reserve).toBe('٤٥٠٠٫٢٥');
 applyLocale('en',browser);expect(memory.file).toBe(file);expect(memory.operation).toBe(operation);
});
it.each(['http://other.test/ar/seller/auctions','http://localhost/ar/checkout','javascript:alert(1)','http://'])('does not turn an unrelated link into a locale action: %s',href=>expect(localeForLink(href,{origin:'http://localhost',pathname:'/en/seller/auctions'})).toBeNull());
it('recognizes only a same-page locale link and leaves existing query state in place',()=>expect(localeForLink('/ar/seller/auctions?new=ignored',{origin:'http://localhost',pathname:'/en/seller/auctions'})).toBe('ar'));
it('captures an old dedicated locale link before its per-form navigation handler',()=>{
 class Target {closest(){return {href:'http://localhost/ar/seller/auctions'};}}
 vi.stubGlobal('Element',Target);
 const preventDefault=vi.fn(),stopImmediatePropagation=vi.fn(),change=vi.fn();
 const event={button:0,target:new Target(),preventDefault,stopImmediatePropagation} as unknown as MouseEvent;
 captureLocaleLink(event,change,{origin:'http://localhost',pathname:'/en/seller/auctions'});
 expect(preventDefault).toHaveBeenCalledOnce();expect(stopImmediatePropagation).toHaveBeenCalledOnce();expect(change).toHaveBeenCalledWith('ar');
});
it.each([{button:1},{button:0,metaKey:true},{button:0,ctrlKey:true},{button:0,shiftKey:true},{button:0,altKey:true}])('does not take over modified or non-primary activation %j',properties=>{
 const change=vi.fn();captureLocaleLink(properties as unknown as MouseEvent,change,{origin:'http://localhost',pathname:'/en/seller/auctions'});expect(change).not.toHaveBeenCalled();
});
it('normalizes only the locale prefix for route-focus identity',()=>expect(stripLocale('/en/seller/auctions')).toBe(stripLocale('/ar/seller/auctions')));
describe('a language switch is one document crossfade that waits for the new copy',()=>{
 function setup({supported=true,reduced=false,fade='450ms',broken=false}={}){
  const attrs=new Set<string>(),listeners=new Map<string,Set<(event:Event)=>void>>(),calls:string[]=[];
  let finish!:()=>void;const finished=new Promise<void>(done=>{finish=done;});
  let pending:Promise<void>|undefined;
  const root={hasAttribute:(name:string)=>attrs.has(name),setAttribute:(name:string)=>attrs.add(name),removeAttribute:(name:string)=>attrs.delete(name)};
  const startViewTransition=vi.fn((update:()=>Promise<void>)=>{if(broken)throw new Error('unavailable');calls.push('snapshot');pending=update();return {finished};});
  const doc={documentElement:root,...(supported?{startViewTransition}:{})};
  const view={document:doc,setTimeout:(run:()=>void,ms:number)=>setTimeout(run,ms),clearTimeout:(id:number)=>clearTimeout(id),
   addEventListener:(type:string,hear:(event:Event)=>void)=>{listeners.set(type,new Set([...(listeners.get(type)??[]),hear]));},
   removeEventListener:(type:string,hear:(event:Event)=>void)=>{listeners.get(type)?.delete(hear);}};
  const announce=(detail:string)=>{for(const hear of [...(listeners.get(LOCALE_SETTLED)??[])])hear({detail} as unknown as Event);};
  vi.stubGlobal('window',{matchMedia:()=>({matches:reduced})});
  vi.stubGlobal('document',doc);
  vi.stubGlobal('getComputedStyle',()=>({getPropertyValue:(name:string)=>name==='--bt-locale-fade'?fade:name==='--bt-motion-none'?'0ms':''}));
  const update=vi.fn(()=>{calls.push('update');});
  return {attrs,listeners,calls,finish,finished,startViewTransition,view:view as unknown as Parameters<typeof crossfadeLocale>[2],announce,update,settle:()=>pending};
 }
 afterEach(()=>vi.useRealTimers());
 it('the first switch after a load snapshots, swaps the language inside the snapshot and holds until the new copy is in',async()=>{
  const t=setup();crossfadeLocale('ar',t.update,t.view);
  expect(t.startViewTransition).toHaveBeenCalledOnce();expect(t.calls).toEqual(['snapshot','update']);expect(t.attrs.has('data-bt-theme-transition')).toBe(true);
  let held=true;void t.settle()!.then(()=>{held=false;});
  const flush=()=>new Promise(resolve=>setTimeout(resolve,0));
  await flush();expect(held).toBe(true);
  t.announce('en');await flush();expect(held).toBe(true);
  t.announce('ar');await flush();expect(held).toBe(false);expect(t.listeners.get(LOCALE_SETTLED)?.size).toBe(0);
  t.finish();await t.finished;await Promise.resolve();await Promise.resolve();expect(t.attrs.has('data-bt-theme-transition')).toBe(false);
 });
 it('never holds the old language longer than the settle limit when the copy is slow',async()=>{
  vi.useFakeTimers();const t=setup();crossfadeLocale('en',t.update,t.view);
  let held=true;void t.settle()!.then(()=>{held=false;});
  await vi.advanceTimersByTimeAsync(899);expect(held).toBe(true);
  await vi.advanceTimersByTimeAsync(1);expect(held).toBe(false);
 });
 it.each([['no snapshot support',{supported:false}],['reduced motion',{reduced:true}],['an unreadable pacing token',{fade:''}]])('switches in place with %s',(_,options)=>{
  const t=setup(options);crossfadeLocale('ar',t.update,t.view);
  expect(t.update).toHaveBeenCalledOnce();expect(t.startViewTransition).not.toHaveBeenCalled();expect(t.attrs.size).toBe(0);
 });
 it('rides a crossfade already under way instead of nesting a second one',()=>{
  const t=setup();t.attrs.add('data-bt-theme-transition');crossfadeLocale('ar',t.update,t.view);
  expect(t.update).toHaveBeenCalledOnce();expect(t.startViewTransition).not.toHaveBeenCalled();expect(t.attrs.has('data-bt-theme-transition')).toBe(true);
 });
 it('a failed snapshot never stops the language from changing',()=>{
  const t=setup({broken:true});crossfadeLocale('ar',t.update,t.view);
  expect(t.update).toHaveBeenCalledOnce();expect(t.attrs.size).toBe(0);expect(t.listeners.get(LOCALE_SETTLED)?.size??0).toBe(0);
 });
});
