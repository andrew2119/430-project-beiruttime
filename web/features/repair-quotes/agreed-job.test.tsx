import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DocumentHost, Element } from '../../../tests/lanes/L16/L10/native-host';

// Only the request is replaced: the query client, its cache and the mounting are real.
const state=vi.hoisted(()=>({locale:'en',asked:[] as unknown[][],answers:[] as unknown[]}));
vi.mock('@/features/identity/session',()=>({useSession:()=>null,authenticatedRequest:async(...asked:unknown[])=>{
 state.asked.push(asked);const answer=state.answers.shift();if(answer instanceof Error)throw answer;return answer;
}}));
vi.mock('@/features/pricing/quote-shared',async()=>{
 const en=(await import('../pricing/quote-en.json')).default;
 const ar=(await import('../pricing/quote-ar.json')).default;
 return {useQuoteCopy:()=>({locale:state.locale,t:state.locale==='ar'?ar:en}),quoteBase:'/quotes',
 post:(body:unknown,key:string)=>({method:'POST',body:JSON.stringify(body),headers:{'Idempotency-Key':key}}),expiry:()=>''};
});
vi.mock('@beirut-time/ui/foundation',()=>({
 Button:({children,onClick}:{children:React.ReactNode;onClick?:()=>void})=><button onClick={onClick}>{children}</button>,
 ButtonLink:({children,href}:{children:React.ReactNode;href:string})=><a href={href}>{children}</a>,
}));
import { AgreedJob } from './repair-page';
import { ApiError } from '../../lib/api/client';

let client:QueryClient,roots:Root[];
beforeEach(()=>{state.locale='en';state.asked=[];state.answers=[];roots=[];client=new QueryClient({defaultOptions:{queries:{retry:false}}});});
afterEach(async()=>{for(const root of roots)await act(async()=>root.unmount());client.clear();vi.unstubAllGlobals();});

const read=(node:Element):string=>((node as unknown as {nodeValue?:string}).nodeValue??node.textContent)+node.children.map(read).join('');
const links=(node:Element):string[]=>[...(node.tagName==='A'?[node.attributes.get('href')!]:[]),...node.children.flatMap(links)];
const settle=()=>act(async()=>{await new Promise(done=>setTimeout(done,5));});
async function show(){
 const document=new DocumentHost();
 vi.stubGlobal('document',document);vi.stubGlobal('window',document.defaultView);vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT',true);
 const page=new Element('div',document),root=createRoot(page as unknown as HTMLElement);
 roots.push(root);
 await act(async()=>root.render(<QueryClientProvider client={client}><AgreedJob quoteId="quote-1" cacheKey="scope:quote-1:1"/></QueryClientProvider>));
 await settle();
 return {page,leave:async()=>{roots.splice(roots.indexOf(root),1);await act(async()=>root.unmount());}};
}
const request=['/api/web/v1/orders/v1/work-authority/jobs/from-quote',{method:'POST',body:'{"quote_id":"quote-1"}',
 headers:{'Idempotency-Key':'repair-job.quote-1'},signal:expect.any(AbortSignal)}];

it('asks again on return and shows what became of the job, not the answer it kept',async()=>{
 state.answers=[{order_id:'order-1'},{order_id:'order-1',state:'expired_released'}];
 const first=await show();
 expect(read(first.page)).toContain('Your care job is open');
 expect(links(first.page)).toEqual(['/en/care/jobs']);
 expect(read(first.page)).not.toContain('order-1');
 await first.leave();
 const again=await show();
 expect(state.asked).toEqual([request,request]);
 expect(read(again.page)).toContain('The time to pay for this job ran out');
 expect(read(again.page)).not.toContain('Your care job is open');
});

it('says the job is opening, then offers another try until it opens',async()=>{
 state.answers=[new Promise(()=>{})];
 const waiting=await show();
 expect(read(waiting.page)).toContain('Opening your care job');
 await waiting.leave();client.clear();
 state.answers=[new Error('Response lost'),{order_id:'order-1'}];
 const shown=await show();
 expect(read(shown.page)).toContain('Your care job is not open yet');
 expect(links(shown.page)).toEqual([]);
 await act(async()=>shown.page.buttons()[0]!.click());await settle();
 expect(read(shown.page)).toContain('Your care job is open');
});

it.each([
 ['pricing_denied','This agreed price is no longer current',[]],
 ['job_already_open','A care job for this repair is already open',['/en/care/jobs']],
])('explains the %s refusal',async(code,words,leads)=>{
 state.answers=[new ApiError(409,code,'')];
 const shown=await show();
 expect(read(shown.page)).toContain(words);
 expect(links(shown.page)).toEqual(leads);
 expect(shown.page.buttons()).toHaveLength(leads.length?0:1);
});

it('speaks Arabic and leads to the Arabic care jobs',async()=>{
 state.locale='ar';state.answers=[new ApiError(409,'job_already_open','')];
 const shown=await show();
 expect(read(shown.page)).toContain('يوجد عمل عناية مفتوح لهذا الإصلاح');
 expect(links(shown.page)).toEqual(['/ar/care/jobs']);
});
