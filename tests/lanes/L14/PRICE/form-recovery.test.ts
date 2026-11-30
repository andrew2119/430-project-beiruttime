import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';

const harness=vi.hoisted(()=>({slots:[] as unknown[],cursor:0,requests:vi.fn(),pending:[] as Promise<unknown>[],locale:'en',query:{isSuccess:false} as unknown}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),
 useState:(initial:unknown)=>{const index=harness.cursor++;if(!(index in harness.slots))harness.slots[index]=initial;return [harness.slots[index],(value:unknown)=>{harness.slots[index]=value;}];},
 useRef:(initial:unknown)=>{const index=harness.cursor++;if(!(index in harness.slots))harness.slots[index]={current:initial};return harness.slots[index];},
}));
vi.mock('@tanstack/react-query',()=>({
 useQuery:()=>harness.query,useInfiniteQuery:()=>({isPending:true,hasNextPage:false}),useQueryClient:()=>({setQueryData:vi.fn(),invalidateQueries:vi.fn()}),
 useMutation:({mutationFn,onSuccess}:{mutationFn:(body:unknown)=>Promise<unknown>;onSuccess?:(result:unknown,body:unknown)=>void})=>({mutate:(body:unknown)=>{harness.pending.push(mutationFn(body).then(result=>onSuccess?.(result,body)).catch(()=>undefined));},reset:()=>{}}),
}));
vi.mock('@/features/identity/session',()=>({useSession:()=>({access_fingerprint:'current'}),authenticatedRequest:harness.requests}));
vi.mock('../../../../web/features/pricing/shared',()=>({
 useCopy:()=>({locale:harness.locale,t:{}}),Desk:'desk',PrivateGate:'gate',Failure:'failure',Loading:'loading',
 command:(body:unknown,key:string,method='POST')=>({method,headers:{'Idempotency-Key':key},body:JSON.stringify(body)}),
}));
vi.mock('@beirut-time/ui/foundation',async original=>({...await original<typeof import('@beirut-time/ui/foundation')>(),...Object.fromEntries(['Badge','Button','Card','Fold','Input','Radio','State'].map(name=>[name,name]))}));
vi.mock('next/link',()=>({default:'a'}));
import PricingPage from '../../../../web/features/pricing/quotes';
import BuyingPage from '../../../../web/features/pricing/buying';

type Node=ReactElement<Record<string,unknown>>;
function nodes(value:unknown):Node[]{
 if(Array.isArray(value))return value.flatMap(nodes);
 if(!value||typeof value!=='object'||!('props' in value))return [];
 const node=value as Node;
 return [node,...nodes(node.props.children)];
}
function mount(page:(props:Record<string,never>)=>unknown){
 const root=page({});
 const inner=nodes(root).find(node=>typeof node.type==='function')!;
 return ()=>{harness.cursor=0;return (inner.type as (props:unknown)=>unknown)(inner.props);};
}
function change(tree:unknown,name:string,value:string){
 const field=nodes(tree).find(node=>node.props.name===name)!;
 (field.props.onValueChange as (value:string)=>void)(value);
}
/** The buyer picks a published watch from the list; no reference is typed. */
function pickWatch(tree:unknown){
 const picker=nodes(tree).find(node=>typeof node.props.onPick==='function')!;
 (picker.props.onPick as (watch:unknown)=>void)({id:'00000000-0000-0000-0000-000000000001',revision:1,title:'Test watch',sale_mode:'offer',sale_state:'available',price:null});
}
async function submit(tree:unknown,name:string){
 const form=nodes(tree).find(node=>node.type==='form'&&nodes(node.props.children).some(field=>field.props.name===name))!;
 (form.props.onSubmit as (event:unknown)=>void)({preventDefault:()=>{}});
 await Promise.all(harness.pending.splice(0));
}
beforeEach(()=>{harness.slots=[];harness.cursor=0;harness.locale='en';harness.pending=[];harness.query={isSuccess:false};harness.requests.mockReset();harness.requests.mockRejectedValue(new Error('Response unavailable'));});
afterEach(()=>{vi.useRealTimers();});
describe('Form command recovery',()=>{
 it('renews unchanged terms after confirmed success and preview expiry',async()=>{
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-17T12:00:00Z'));
  const render=mount(PricingPage);
  pickWatch(render());
  change(render(),'price','5000.00');
  harness.requests.mockResolvedValueOnce({id:'quote-1',expires_at:'2026-11-17T12:15:00Z'});
  await submit(render(),'price');
  vi.setSystemTime(new Date('2026-11-17T12:15:00Z'));
  change(render(),'price','6000.00');
  change(render(),'price','5000.00');
  harness.locale='ar';
  await submit(render(),'price');
  await submit(render(),'price');
  const calls=harness.requests.mock.calls.map(([url,options])=>({url,...options}));
  expect(calls).toHaveLength(3);
  expect(calls[1].body).toBe(calls[0].body);
  expect(calls[1].headers['Idempotency-Key']).not.toBe(calls[0].headers['Idempotency-Key']);
  expect(calls[2]).toEqual(calls[1]);
 });
 it.each([
  {page:PricingPage,picks:true,amount:'price',query:{isSuccess:false} as unknown},
  // Buying readiness types no reference: the draft takes the watch of the picked fee preview.
  {page:BuyingPage,picks:false,amount:'draft_amount',query:{isSuccess:true,data:{reservation:{status:'not_selected'},
   quote:{status:'available',record:{id:'quote-1',subject_id:'00000000-0000-0000-0000-000000000001',subject_revision:1,currency:'USD'}},routes:[],drafts:[]}}},
 ])('reuses the original reference after changed input and language for $amount',async({page,picks,amount,query})=>{
  harness.query=query;
  const render=mount(page);
  if(picks)pickWatch(render());
  change(render(),amount,'5000.00');
  await submit(render(),amount);
  change(render(),amount,'6000.00');
  await submit(render(),amount);
  harness.locale='ar';
  change(render(),amount,'5000.00');
  await submit(render(),amount);
  expect(harness.requests).toHaveBeenCalledTimes(3);
  const calls=harness.requests.mock.calls.map(([url,options])=>({url,...options}));
  expect(calls[0].headers['Idempotency-Key']).toBeTruthy();
  expect(calls[1].headers['Idempotency-Key']).not.toBe(calls[0].headers['Idempotency-Key']);
  expect(calls[2]).toEqual(calls[0]);
 });
});
