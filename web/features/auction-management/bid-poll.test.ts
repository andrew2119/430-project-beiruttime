import {afterEach,beforeEach,expect,it,vi} from 'vitest';
// The query library never polls on a server, so run it as it runs in the browser.
vi.hoisted(()=>{Object.assign(globalThis,{window:globalThis});});
import {QueryClient,QueryObserver} from '@tanstack/react-query';
vi.mock('@/features/identity/session',()=>({useSession:vi.fn(),useSessionState:vi.fn(),authenticatedRequest:vi.fn(),refreshSession:vi.fn(),signInHref:vi.fn()}));
vi.mock('@/lib/api/client',async original=>({...await original<typeof import('@/lib/api/client')>(),request:vi.fn()}));
import {request} from '@/lib/api/client';
import {listingAuctionQuery} from './bid-slot';
const send=vi.mocked(request);
const lot={id:'sample-auction',listing_id:'sample-listing',currency:'USD'};
beforeEach(()=>{vi.useFakeTimers();send.mockReset();});
afterEach(()=>vi.useRealTimers());
async function readsDuring(items:unknown[],ms:number){
  send.mockResolvedValue({items});
  const client=new QueryClient();const observer=new QueryObserver(client,listingAuctionQuery('sample-listing'));
  const stop=observer.subscribe(()=>{});
  await vi.advanceTimersByTimeAsync(ms);
  stop();client.clear();
  return send.mock.calls.length;
}
it.each([
  ['no auction',[]],
  ['an ended auction',[{...lot,status:'ended'}]],
  ['a closed auction with a winner',[{...lot,status:'live',mode:'closed_winner'}]],
  ['a closed auction without a sale',[{...lot,status:'live',mode:'closed_no_sale'}]],
  ['a cancelled auction whose end is still ahead',[{...lot,status:'live',mode:'cancelled'}]],
  ['a scheduled auction cancelled before it opened',[{...lot,status:'scheduled',mode:'cancelled'}]],
  ['an auction ended under purchase review',[{...lot,status:'live',mode:'ended_legacy_review'}]],
  ['a cancelled status',[{...lot,status:'cancelled'}]],
  ['a mode it does not know',[{...lot,status:'live',mode:'archived'}]],
])('reads the bid panel once and does not poll for a watch with %s',async(_name,items)=>{
  expect(await readsDuring(items,5000)).toBe(1);
});
it.each([
  ['live',{...lot,status:'live',mode:'bidding'}],
  ['scheduled',{...lot,status:'scheduled'}],
  ['live, first bid pending',{...lot,status:'live',mode:'first_bid_pending'}],
  ['live, listing edit pending',{...lot,status:'live',mode:'listing_edit_pending'}],
  ['scheduled, prebid pending',{...lot,status:'scheduled',mode:'prebid_pending'}],
  ['scheduled, prebid reserved',{...lot,status:'scheduled',mode:'prebid_reserved'}],
  ['live, cancellation pending',{...lot,status:'live',mode:'cancellation_pending'}],
])('keeps refreshing the bid panel every second on a %s auction',async(_name,item)=>{
  expect(await readsDuring([item],5000)).toBe(6);
});
