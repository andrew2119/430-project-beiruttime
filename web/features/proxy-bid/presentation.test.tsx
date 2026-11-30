import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient } from '@tanstack/react-query';
import { LocaleContext } from '@/shell/locale-context';
import { PageReadProvider, usePageReadScope } from '@/lib/page-speed/provider';
import PricingPage from '../pricing/quotes';
import BuyingPage from '../pricing/buying';
import InboxPage from '../inbox/page';
import Checkout from '../buy-now/checkout';
import OrderDetail from '../buy-now/order-detail';
import BuyerWorkspace from './buyer-workspace';
import contracts from './delivery-contract.json';
import { inboxRead } from './inbox-read';
import { activityRead } from './activity-read';
import { BuyerActions } from './buyer-actions';
import orderEn from '../buy-now/en.json';
import pricingEn from '../pricing/en.json';
import pricingAr from '../pricing/ar.json';
import inboxEn from '../inbox/en.json';
import inboxAr from '../inbox/ar.json';
import { Select } from '@beirut-time/ui';

// Server rendering cannot run the mounted authorization refresh. These
// presentation cases supply its settled answer through the shared observer.
vi.mock('@/lib/page-speed/read',async load=>{
  const shared=await load<typeof import('@/lib/page-speed/read')>();
  return {...shared,usePageRead:(...args:Parameters<typeof shared.usePageRead>)=>({
    ...shared.usePageRead(...args),isFetchedAfterMount:true,isFetching:false,
  })};
});
const session=vi.hoisted(()=>({access_fingerprint:'visual-owner',principal:{actor:{subject_id:'00000000-0000-4000-8000-000000000001'},roles:['buyer'],permissions:['orders.intake','orders.manage'],organization_grants:[]}}));
vi.mock('@/features/identity/session',()=>({useSession:()=>session,useSessionState:()=>'authenticated',authenticatedRequest:vi.fn(),refreshSession:vi.fn(),signInHref:(next:string,locale:string)=>`/${locale}/account?next=${encodeURIComponent(next)}`}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:'visual-owner',roles:['buyer']})}));
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn(),refresh:vi.fn()}),usePathname:()=>'/en/buyer'}));
const id='00000000-0000-4000-8000-000000000005';
const order={id,watch_id:'00000000-0000-4000-8000-000000000006',quote_id:'00000000-0000-4000-8000-000000000004',organization_id:null,state:'awaiting_payment',revision:1,currency:'USD',total_minor:515000,deadline:'2099-01-01T00:00:00Z',is_demo:true};
let client:QueryClient;
beforeEach(()=>{client=new QueryClient({defaultOptions:{queries:{retry:false,staleTime:Infinity}}});});
function Seed({children}:{children:React.ReactNode}) {
  const scope=usePageReadScope();
  for(const entry of client.getQueryCache().getAll()) scope.client.setQueryData(entry.queryKey,entry.state.data);
  return children;
}
function render(children:React.ReactNode,locale:'en'|'ar'='en') {
  return renderToStaticMarkup(<LocaleContext value={locale}><PageReadProvider><Seed>{children}</Seed></PageReadProvider></LocaleContext>);
}
function seedInbox(unread=1) {
  client.setQueryData(['l07','visual-owner','notice-preferences'],{optional_enabled:true,revision:2});
  client.setQueryData(['bt-page','member:visual-owner','inbox','visual-owner','notices',null],{items:[{id:'notice-A',revision:1,kind:'outbid',required:true,read_at:unread?null:'2030-01-02T00:00:00Z',event_time:'2030-01-01T00:00:00Z',resource_id:id,resource_revision:1,sample:true,destination:'/buyer'}],unread_count:unread,total_count:1,next_cursor:null});
  client.setQueryData(['l07','visual-owner','inbox'],{pages:[client.getQueryData(['bt-page','member:visual-owner','inbox','visual-owner','notices',null])],pageParams:[null]});
}
describe('Buyer-area presentation contract',()=>{
  it.each(['en','ar'] as const)('uses true navigation links and menu-backed selects in %s',locale=>{
    client.setQueryData(['l07','visual-owner','quotes'],{items:[]});
    const html=render(<PricingPage/>,locale);
    expect(html).toContain((locale==='ar'?pricingAr:pricingEn).pricesTitle);
    expect(html).toContain(`href="/${locale}/inbox"`);expect(html).toContain('aria-current="page"');
    expect(html).toContain('aria-haspopup="menu"');
  });
  it('keeps the controlled currency Select correct for switch-back',()=>{
    const onValueChange=vi.fn();
    for(const value of ['USD','LBP','USD']) {
      const html=render(<Select aria-label="Currency" value={value} onValueChange={onValueChange} options={[{value:'USD',label:'USD'},{value:'LBP',label:'LBP'}]}/>);
      expect(html.replace(/<[^>]*>/g,'')).toContain(value);
      expect(html).toContain('aria-haspopup="menu"');
    }
    expect(onValueChange).not.toHaveBeenCalled();
  });
  it.each(['en','ar'] as const)('retains non-binding readiness, payment and offer-send labels in %s',locale=>{
    const copy=locale==='ar'?pricingAr:pricingEn;
    client.setQueryData(['l07','visual-owner','readiness',{reservation:'',quote:''}],{reservation:{status:'not_selected'},quote:{status:'not_selected'},routes:[],drafts:[{id:'draft-A',subject_id:id,subject_revision:1,currency:'USD',amount_minor:50000,revision:1}]});
    const html=render(<BuyingPage/>,locale);
    expect(html).toContain(copy.noCommitment);
    for(const label of [copy.pay,copy.sendOffer]) expect(html).toContain(label);
    expect(html).toContain(copy.loadReadiness);expect(html).toContain('aria-haspopup="menu"');
  });
  it.each(['en','ar'] as const)('renders the shared switch and independent notice actions in %s',locale=>{
    seedInbox();
    const html=render(<InboxPage/>,locale);
    const copy=locale==='ar'?inboxAr:inboxEn;
    expect(html).toContain('role="switch"');expect(html).toContain('aria-checked="true"');
    for(const label of [copy.markRead,copy.clearNotice,copy.openRecord]) expect(html).toContain(label);
  });
  it.each(['en','ar'] as const)('mounts buyer navigation and watch selection inside the declared workspace in %s',locale=>{
    seedInbox();
    client.setQueryData(['bt-page','member:visual-owner',...activityRead('visual-owner','leading',null).key],{schema_version:2,state:'available',total:0,next_cursor:null,items:[]});
    client.setQueryData(['bt-page','member:visual-owner',...inboxRead('visual-owner',null).key],
      client.getQueryData(['bt-page','member:visual-owner',...inboxRead('visual-owner',null).key]));
    const html=render(<BuyerWorkspace/>,locale);
    expect(html).toContain('name="watch_id"');expect(html).toContain(`href="/${locale}/inbox"`);
    expect(html).toContain('●');expect(html).toContain(locale==='ar'?'إشعارات غير مقروءة':'Unread notices');
    expect(html).toContain(`action="/${locale}/checkout"`);expect(html).toContain('name="watch"');
    for(const entry of contracts) {
      expect(entry.proof).toBe('owed');expect(entry.kind).toBe('reads');
    }
  });
  it('removes the unread dot when no notices remain unread',()=>{
    seedInbox(0);expect(render(<BuyerActions fingerprint="visual-owner"/>)).not.toContain('●');
  });
  it.each(['en','ar'] as const)('keeps real order links in the shared checkout composition in %s',locale=>{
    client.setQueryData(['l08-orders','visual-owner'],{items:[order]});
    const html=render(<Checkout/>,locale);
    expect(html).toContain(`/${locale}/checkout/${id}`);expect(html).toContain(order.id);
  });
  it('retains permission-gated hold and intake forms with reasons',()=>{
    client.setQueryData(['l08-order','visual-owner',id,null],{order,history:[{action:'reserve',revision:1,occurred_at:'2030-01-01T00:00:00Z'}]});
    const html=render(<OrderDetail id={id}/>);
    for(const label of [orderEn.reason,orderEn.actualWatch,orderEn.condition]) expect(html).toContain(label);
    expect(html).toContain(id);
  });
});

vi.mock('@/shell/foundation/path',async importOriginal=>({
  ...await importOriginal<typeof import('@/shell/foundation/path')>(),usesFoundationShell:()=>true,
}));
