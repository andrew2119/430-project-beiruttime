import {beforeEach,describe,expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {LocaleContext} from '@/shell/locale-context';
import BuyerWorkspace from './buyer-workspace';
import {ApiError} from '@/lib/api/client';
import {activityRead} from './activity-read';
const scope=vi.hoisted(()=>({current:null as unknown}));
vi.mock('@/lib/page-speed/provider',()=>({usePageReadScope:()=>scope.current}));
const session=vi.hoisted(()=>({state:'authenticated' as 'restoring'|'unavailable'|'signed-out'|'authenticated',fingerprint:'owner-A' as string|null,subjectId:'buyer-a',signedIn:true,organizationId:null as string|null,roles:['buyer']}));
vi.mock('./session',()=>({useBuyerSession:()=>session,authenticatedRequest:vi.fn(),refreshSession:vi.fn(),signInHref:(next:string,locale:string)=>`/${locale}/account?next=${encodeURIComponent(next)}`}));
const activity={schema_version:2,state:'available',total:1000,next_cursor:'page-2',items:[{auction_id:'auction-A',listing_id:'watch-A',status:'leading',lifecycle:'live',current_price_minor:16000,currency:'USD',revision:1,starts_at:'2030-01-01T10:00:00Z',ends_at:'2030-01-01T12:00:00Z',private_maximum_minor:450000}]};
function render(data:unknown=activity,locale:'en'|'ar'='en',denied=false) {
  const client=new QueryClient();
  scope.current={key:'member:owner-A',client,valid:()=>true};
  const key=['bt-page','member:owner-A',...activityRead('owner-A','leading',null).key];
  client.setQueryData(key,data);
  if(denied) client.getQueryCache().find({queryKey:key})!.setState({status:'error',error:new ApiError(403,'denied',''),fetchStatus:'idle'});
  return renderToStaticMarkup(<LocaleContext value={locale}><QueryClientProvider client={client}><BuyerWorkspace/></QueryClientProvider></LocaleContext>);
}
beforeEach(()=>{session.state='authenticated';session.fingerprint='owner-A';session.signedIn=true;session.organizationId=null;session.roles=['buyer'];});
describe('current buyer activity',()=>{
  it.each(['restoring','unavailable','signed-out'] as const)('clears private presentation while identity is %s',state=>{
    session.state=state;
    const html=render();expect(html).not.toContain('auction-A');expect(html).not.toContain('name="watch_id"');
  });
  it('denies represented business scope and changed identity',()=>{
    session.organizationId='business';expect(render()).not.toContain('auction-A');
    session.organizationId=null;session.fingerprint='owner-B';expect(render()).not.toContain('auction-A');
  });
  it.each(['en','ar'] as const)('renders current facts, canonical controls and paging in %s',locale=>{
    const html=render(activity,locale);
    expect(html).toContain(locale==='en'?'My buying workspace':'مساحة المشتري');
    expect(html).toContain(locale==='en'?'Activity view':'عرض النشاط');
    expect(html).toContain(locale==='en'?'You are leading':'أنت المتصدر');
    expect(html).toContain('/'+locale+'/buyer/auctions/watch-A');
    expect(html).not.toContain('450000');expect(html).not.toContain('private_maximum_minor');
    expect(html).toContain(locale==='en'?'Next page':'الصفحة التالية');
    expect(html).toContain(locale==='ar'?'١٬٠٠٠':'1,000');
  });
  it.each([0,1,1000000])('uses the source total %s rather than visible row count',total=>{
    const html=render({...activity,total,items:[]});expect(html).toContain(new Intl.NumberFormat('en').format(total));
  });
  it('clears cached rows and totals after current access denial',()=>{
    const html=render({...activity,total:987654},'en',true);
    expect(html).not.toContain('987,654');expect(html).not.toContain('auction-A');
    expect(html).toContain('Your current account cannot use buyer actions.');
  });
  it('renders source outage and an actionable empty state',()=>{
    expect(render({schema_version:2,state:'unavailable',items:[],total:null,next_cursor:null})).toContain('Temporarily unavailable');
    expect(render({...activity,items:[],total:0,next_cursor:null})).toContain('No activity in this view');
  });
});


it.each(['en','ar'] as const)('uses the canonical listing reference for a result in %s',locale=>{
  const html=render({...activity,items:[{is_demo:true,auction_id:'auction-ended',watch_id:'physical-watch',listing_id:'catalog-listing',revision:2,state:'lost',currency:'USD',final_minor:500000,ended_at:'2030-01-01T00:00:00Z',order_id:null,completed_sale:false,next_action:'view_auction'}]},locale);
  expect(html).toContain('/'+locale+'/watches/catalog-listing');
  expect(html).not.toContain('/watches/physical-watch');
});
