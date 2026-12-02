import {beforeEach,describe,expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {LocaleContext} from '@/shell/locale-context';
import {watchRead} from '@/features/discovery/reads';
import BuyerWorkspace from './buyer-workspace';
const session=vi.hoisted(()=>({state:'authenticated' as 'restoring'|'unavailable'|'signed-out'|'authenticated',fingerprint:'owner-A' as string|null,subjectId:'00000000-0000-0000-0000-000000000001',signedIn:true,organizationId:null as string|null,roles:['buyer']}));
// A notice opens its record through the page router, which a static render does not mount.
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn()})}));
// Page reads answer only what a test hands them; the rest (the Inbox's notices among them) stay loading,
// so the workspace's own states are what is checked.
const answers=vi.hoisted(()=>new Map<string,unknown>());
vi.mock('@/lib/page-speed/read',()=>({usePageRead:(read:{key:readonly unknown[]}|null)=>{
  const data=read?answers.get(JSON.stringify(read.key)):undefined;
  return data===undefined?{data:undefined,isPending:true,isError:false}:{data,isPending:false,isError:false};
}}));
vi.mock('./session',()=>({useBuyerSession:()=>session,authenticatedRequest:vi.fn(),refreshSession:vi.fn(),signInHref:(next:string,locale:string)=>`/${locale}/account?next=${encodeURIComponent(next)}`}));
const activity={version:1,as_of:'2030-01-01T10:00:00Z',final_results_available:false,
  bids:{state:'available',next_cursor:null,items:[{auction_id:'auction-A',listing_id:'watch-A',status:'leading',current_price_minor:16000,currency:'USD',revision:1,ends_at:'2030-01-01T12:00:00Z',is_demo:true,private_maximum_minor:450000}]},
  reservations:{state:'available',next_cursor:null,items:[{reservation_id:'reservation-A',listing_id:'watch-B',state:'awaiting_payment',total_minor:24000,currency:'USD',revision:1,expires_at:'2030-01-01T12:00:00Z',is_demo:true,order_kind:'sale',payment_available:false,delivery_available:false}]},
};
function render(client:QueryClient,locale:'en'|'ar'='en') {
  return renderToStaticMarkup(<LocaleContext value={locale}><QueryClientProvider client={client}><BuyerWorkspace/></QueryClientProvider></LocaleContext>);
}
beforeEach(()=>{answers.clear();session.state='authenticated';session.fingerprint='owner-A';session.signedIn=true;session.organizationId=null;session.roles=['buyer'];});
describe('buyer workspace private presentation',()=>{
  it.each(['restoring','unavailable'] as const)('does not expose cached data or invent sign-out while identity is %s',state=>{
    const client=new QueryClient();client.setQueryData(['L06','buyer-workspace','owner-A'],activity);
    session.state=state;
    const html=render(client);
    expect(html).not.toContain('auction-A');expect(html).not.toContain('Go to sign in');
    expect(html).toContain(state==='restoring'?'Loading':'Temporarily unavailable');
  });
  it('does not expose individual activity in a represented business context',()=>{
    const client=new QueryClient();client.setQueryData(['L06','buyer-workspace','owner-A'],activity);
    session.organizationId='business-A';
    const html=render(client);
    expect(html).toContain('Your current account cannot use buyer actions.');expect(html).not.toContain('reservation-A');expect(html).not.toContain('auction-A');
  });
  it.each([
    ['awaiting_notification','Not paid yet. Payment needs a verified email or phone on your account.'],
    ['awaiting_payment','Not paid yet. Open the reservation to check its status.'],
    ['payment_unknown','Payment is not confirmed yet. Open the reservation to follow it.'],
  ])('says where a %s reservation stands without calling payment unavailable',(state,line)=>{
    const client=new QueryClient();
    client.setQueryData(['L06','buyer-workspace','owner-A'],{...activity,reservations:{...activity.reservations,items:[{...activity.reservations.items[0],state}]}});
    const html=render(client);
    expect(html).toContain(line);expect(html).not.toContain('are not available yet');
  });
  it('renders real DTO activity and honest payment limitations',()=>{
    const client=new QueryClient();client.setQueryData(['L06','buyer-workspace','owner-A'],activity);
    const html=render(client);
    expect(html).toContain('You are leading');expect(html).toContain('Awaiting payment');
    expect(html).toContain('Not paid yet.');expect(html).toContain('Sample listing');
    expect(html).not.toContain('>reservation-A<');expect(html).not.toContain('>auction-A<');
    expect(html).toContain('/en/checkout/reservation-A');expect(html).not.toContain('/checkout?order=');
    expect(html).not.toContain('memory-only');expect(html).not.toContain('private_maximum_minor');expect(html).not.toContain('450000');
  });
  it('names each watch instead of printing a record number',()=>{
    const client=new QueryClient();client.setQueryData(['L06','buyer-workspace','owner-A'],activity);
    answers.set(JSON.stringify(watchRead('watch-A').key),{title:'Cedar Diver 40'});
    const html=render(client);
    expect(html).toContain('<bdi>Cedar Diver 40</bdi>');expect(html).toContain('Loading the watch…');expect(html).not.toContain('>watch-B<');
  });
  it('uses the Arabic dictionary and safe locale links',()=>{
    const client=new QueryClient();client.setQueryData(['L06','buyer-workspace','owner-A'],activity);
    const html=render(client,'ar');
    expect(html).toContain('أنت المتصدر');expect(html).toContain('بانتظار الدفع');expect(html).toContain('/ar/watches/watch-A');
    expect(html).toContain('/ar/checkout/reservation-A');
  });
  it('never reuses the previous account partition',()=>{
    const client=new QueryClient();client.setQueryData(['L06','buyer-workspace','owner-A'],activity);
    session.fingerprint='owner-B';
    const html=render(client);
    expect(html).not.toContain('auction-A');expect(html).not.toContain('reservation-A');expect(html).toContain('Loading');
  });
  it('purges private presentation on sign out even with cached answers',()=>{
    const client=new QueryClient();client.setQueryData(['L06','buyer-workspace','owner-A'],activity);
    session.state='signed-out';session.signedIn=false;session.fingerprint=null;
    const html=render(client);
    expect(html).toContain('Sign in');expect(html).not.toContain('auction-A');expect(html).not.toContain('reservation-A');
  });
  it('labels a failed source separately and sends unconfirmed requests to Checkout',()=>{
    const client=new QueryClient();client.setQueryData(['L06','buyer-workspace','owner-A'],{
      ...activity,bids:{state:'unavailable',items:[],next_cursor:null},reservations:{...activity.reservations,items:[]},
    });
    const html=render(client);
    expect(html).toContain('Temporarily unavailable');expect(html).toContain('still waiting to be confirmed is listed in Checkout');
    expect(html).toContain('/en/checkout');
  });
});
