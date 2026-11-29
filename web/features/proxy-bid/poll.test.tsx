import {afterEach,beforeEach,expect,it,vi} from 'vitest';
// The query library never polls on a server, so run it as it runs in the browser.
vi.hoisted(()=>{Object.assign(globalThis,{window:globalThis});});
import {renderToStaticMarkup} from 'react-dom/server';
import {QueryClient,QueryObserver,type QueryObserverOptions} from '@tanstack/react-query';
const seen=vi.hoisted(()=>({options:null as unknown}));
vi.mock('@tanstack/react-query',async original=>({...await original<typeof import('@tanstack/react-query')>(),
  useQuery:(options:unknown)=>{seen.options=options;return {isPending:true,isSuccess:false,isError:false,data:undefined,refetch:vi.fn()};},useQueryClient:()=>({invalidateQueries:vi.fn()})}));
vi.mock('./session',()=>({useBuyerSession:()=>({state:'signed-out',signedIn:false}),authenticatedRequest:vi.fn(),refreshSession:vi.fn(),signInHref:vi.fn()}));
vi.mock('@/features/identity/session',()=>({useSession:vi.fn(),useSessionState:vi.fn(),authenticatedRequest:vi.fn(),refreshSession:vi.fn(),signInHref:vi.fn()}));
vi.mock('@/lib/api/client',async original=>({...await original<typeof import('@/lib/api/client')>(),request:vi.fn()}));
import {request} from '@/lib/api/client';
import ProxyBidSlot from './proxy-bid';
const send=vi.mocked(request);
const lot={id:'00000000-0000-0000-0000-000000000006',listing_id:'00000000-0000-0000-0000-000000000007',currency:'USD',revision:1};
beforeEach(()=>{vi.useFakeTimers();send.mockReset();});
afterEach(()=>vi.useRealTimers());
// Runs the slot's own query for a while and counts the reads it makes.
async function readsDuring(items:unknown[],ms:number){
  send.mockResolvedValue({items});
  renderToStaticMarkup(<ProxyBidSlot locale="en" resourceId={lot.listing_id}/>);
  const client=new QueryClient();const observer=new QueryObserver(client,seen.options as QueryObserverOptions);
  const stop=observer.subscribe(()=>{});
  await vi.advanceTimersByTimeAsync(ms);
  stop();client.clear();
  return send.mock.calls.length;
}
it.each([
  ['no auction',[]],
  ['an ended auction',[{...lot,status:'ended'}]],
  ['a cancelled auction',[{...lot,status:'live',mode:'cancelled'}]],
])('reads the private maximum panel once and does not poll for a watch with %s',async(_name,items)=>{
  expect(await readsDuring(items,5000)).toBe(1);
});
it('keeps refreshing the private maximum panel every second on a live auction',async()=>{
  expect(await readsDuring([{...lot,status:'live',mode:'bidding'}],5000)).toBe(6);
});
