import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {expect,it,vi} from 'vitest';
import {watchRead} from '@/features/discovery/reads';
import PrebidSlot from './prebid-slot';
import en from './en.json';
import ar from './ar.json';
// The watch's name is the shared watch read's; it answers only what a test hands it and otherwise stays loading.
const answers=vi.hoisted(()=>new Map<string,unknown>());
vi.mock('@/lib/page-speed/read',()=>({usePageRead:(read:{key:readonly unknown[]}|null)=>{
 const data=read?answers.get(JSON.stringify(read.key)):undefined;
 return data===undefined?{data:undefined,isPending:true,isError:false}:{data,isPending:false,isError:false};
}}));
vi.mock('@/features/identity/session',()=>({useSession:()=>({access_fingerprint:'current-buyer',principal:{roles:['buyer'],actor:{subject_id:'current-buyer'}}}),useSessionState:()=>'authenticated',authenticatedRequest:vi.fn()}));
function render(locale:'en'|'ar',operation:object|null,previous?:object){
 const cache=new QueryClient();
 cache.setQueryData(['prebid-lots','listing'],{items:[{id:'auction',listing_id:'listing',currency:'USD',status:'live'}]});
 cache.setQueryData(['my-prebid','current-buyer','auction'],{operation});
 if(previous)cache.setQueryData(['my-prebid','previous-buyer','auction'],{operation:previous});
 return renderToStaticMarkup(createElement(QueryClientProvider,{client:cache},createElement(PrebidSlot,{locale,resourceId:'listing',standalone:true})));
}
it.each(['en','ar'] as const)('keeps historical pending outcomes in %s without purchase or checkout controls',locale=>{
 const t=locale==='ar'?ar:en;
 const html=render(locale,{status:'pending',order_id:'own-order',quote_id:'own-quote'});
 expect(html).toContain(t.pending);expect(html).toContain(t.history);expect(html).not.toContain('/checkout');expect(html).not.toContain('<form');expect(html).not.toContain('<button');
});
it('never lets a different buyer restore another historical reference',()=>{
 const html=render('en',null,{status:'pending',order_id:'previous-order',quote_id:'previous-quote'});
 expect(html).toContain(en.outcomeNone);expect(html).not.toContain(en.pending);expect(html).not.toContain(en.history);expect(html).not.toContain('previous-');expect(html).not.toContain('/checkout');
});
it('names the watch from the shared watch read',()=>{
 answers.set(JSON.stringify(watchRead('listing').key),{title:'Cedar Diver 40'});
 try { expect(render('en',null)).toContain('Cedar Diver 40'); } finally { answers.clear(); }
});
