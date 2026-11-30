import { beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

type Asked={queryKey:unknown[];queryFn:(context:{signal:AbortSignal})=>Promise<unknown>};
const state=vi.hoisted(()=>({locale:'en',asked:[] as Asked[],answer:{} as {data?:unknown;isError?:boolean;isFetching?:boolean}}));
vi.mock('@tanstack/react-query',()=>({
 useQuery:(options:Asked)=>{state.asked.push(options);return {data:undefined,isError:false,isFetching:false,refetch:()=>{},...state.answer};},
 useMutation:()=>({}),useQueryClient:()=>({}),
}));
vi.mock('@/features/identity/session',()=>({authenticatedRequest:vi.fn(),useSession:()=>null}));
vi.mock('@/features/pricing/s2-shared',async()=>{
 const en=(await import('../../../../web/features/pricing/s2-en.json')).default;
 const ar=(await import('../../../../web/features/pricing/s2-ar.json')).default;
 return {useQuoteCopy:()=>({locale:state.locale,t:state.locale==='ar'?ar:en}),quoteBase:'/quotes',
 post:(body:unknown,key:string)=>({method:'POST',body:JSON.stringify(body),headers:{'Idempotency-Key':key}}),expiry:()=>'',
 QuoteFailure:()=>null,QuoteDesk:()=>null,QuoteGate:()=>null,QuoteScope:()=>null,SamplePolicy:()=>null,useQuoteScope:()=>({})};
});
vi.mock('@beirut-time/ui',()=>({
 Button:({children}:{children:React.ReactNode})=><button>{children}</button>,
 ButtonLink:({children,href}:{children:React.ReactNode;href:string})=><a href={href}>{children}</a>,
 BidiReference:()=>null,Card:()=>null,Checkbox:()=>null,Input:()=>null,Textarea:()=>null,LoadingRows:()=>null,SectionState:()=>null,StatusBadge:()=>null,
}));
import { AgreedJob } from '../../../../web/features/repair-quotes/repair-page';
import { authenticatedRequest } from '../../../../web/features/identity/session';

beforeEach(()=>{state.locale='en';state.asked=[];state.answer={};vi.mocked(authenticatedRequest).mockReset();});
const render=()=>renderToStaticMarkup(<AgreedJob quoteId="quote-1" cacheKey="scope:quote-1:1"/>);

it('asks Orders for the job of the agreed price, the same way every time',async()=>{
 expect(render()).toContain('Opening your care job');
 const asked=state.asked[0]!;
 expect(asked.queryKey).toEqual(['l14','scope:quote-1:1','job']);
 const signal=new AbortController().signal;
 await asked.queryFn({signal});
 expect(vi.mocked(authenticatedRequest).mock.calls[0]).toEqual(['/api/web/v1/orders/v1/work-authority/jobs/from-quote',
  {method:'POST',body:'{"quote_id":"quote-1"}',headers:{'Idempotency-Key':'repair-job.quote-1'},signal}]);
});

it('leads to the care jobs once the job is open, and offers another try until then',()=>{
 state.answer={data:{order_id:'order-1'}};
 const open=render();
 expect(open).toContain('href="/en/care/jobs"');
 expect(open).not.toContain('order-1');
 state.answer={isError:true};
 const failed=render();
 expect(failed).toContain('role="alert"');
 expect(failed).toContain('<button>');
 expect(failed).not.toContain('/care/jobs');
 state.answer={isError:true,isFetching:true};
 expect(render()).toContain('Opening your care job');
 state.locale='ar';state.answer={data:{order_id:'order-1'}};
 expect(render()).toContain('href="/ar/care/jobs"');
});
