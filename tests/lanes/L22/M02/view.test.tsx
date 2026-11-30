import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError } from '../../../../web/lib/api/client';
import { LocaleContext } from '../../../../web/shell/locale-context';
import SavedPage from '../../../../web/features/saved-watches/page';
import { copy } from '../../../../web/features/saved-watches/copy';
const state = vi.hoisted(()=>{
  const blank=()=>({data:undefined as unknown,error:null as unknown,isPending:false,isError:false,isFetching:false,refetch:vi.fn()});
  return {session:true,read:blank(),updates:blank()};
});
vi.mock('@/features/identity/session',()=>({useSession:()=>state.session?{access_fingerprint:'current'}:null,useSessionState:()=>state.session?'authenticated':'signed-out',authenticatedRequest:vi.fn(),signInHref:()=>'/en/account?next=%2Fsaved'}));
vi.mock('@/features/saved-watches/read',()=>({savedBase:'/v1/saved-watches',savedRead:()=>'list',savedAlertsRead:()=>'updates',savedRecordRead:()=>'record'}));
vi.mock('@/features/saved-watches/tabs',()=>({SavedTabs:()=>null}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:(read:string)=>read==='updates'?state.updates:state.read}));
vi.mock('@/lib/page-speed/arrival',()=>({AnswerArrival:({children}:{children:unknown})=>children}));
function render(locale:'en'|'ar') {return renderToStaticMarkup(<LocaleContext value={locale}><SavedPage/></LocaleContext>);}
const watch=(patch:Record<string,unknown>)=>({watch_id:'watch-1',revision:1,saved:true,alerts:[],status:'available',title:'Field watch',price_minor:500001,sale_mode:'fixed',...patch});
const list=(items:unknown[],total=items.length)=>({items,total,offset:0,limit:20});
beforeEach(()=>{
  state.session=true;
  for(const read of [state.read,state.updates]) Object.assign(read,{data:undefined,error:null,isPending:false,isError:false,isFetching:false});
});
describe('private saved watch view',()=>{
  it.each(['en','ar'] as const)('labels unavailable records, missing facts and exact dollars in %s',locale=>{
    state.read.data=list([watch({status:'unavailable',title:null,price_minor:null}),watch({watch_id:'watch-2',alerts:['price'],title:'ساعة طويلة / Long watch ⌚ '.repeat(30)})],1000);
    const html=render(locale),c=copy[locale];
    expect(html).toContain(c.unavailable);expect(html).toContain(c.unnamed);expect(html).toContain(c.priceMissing);
    expect(html).toContain(locale==='ar'?'٥٬٠٠٠٫٠١':'5,000.01');
    expect((html.match(/<h1\b/g)??[]).length).toBe(1);
    expect(html).toContain(c.next);expect(html).toContain('Long watch ⌚');
    expect(html).not.toContain(`/${locale}/watches/watch-1"`);expect(html).toContain(`/${locale}/watches/watch-2"`);
  });
  it.each(['en','ar'] as const)('marks a sold watch honestly and offers no further alert choices in %s',locale=>{
    state.read.data=list([watch({status:'sold',alerts:['sold']})]);
    const html=render(locale),c=copy[locale];
    expect(html).toContain(c.sold);expect(html).toContain(c.soldNote);expect(html).toContain(c.lastAmount);
    expect(html).not.toContain(c.alertsLegend);expect(html).toContain(c.remove);
  });
  it.each(['en','ar'] as const)('offers bid alerts for auctions and ending alerts only with a fixed end in %s',locale=>{
    const c=copy[locale];
    state.read.data=list([watch({})]);
    const fixed=render(locale);
    expect(fixed).toContain(c.price);expect(fixed).not.toContain(c.bid);expect(fixed).not.toContain(c.ending);
    state.read.data=list([watch({sale_mode:'auction',ends_at:'2026-12-01T10:00:00Z'})]);
    const auction=render(locale);
    expect(auction).toContain(c.bid);expect(auction).toContain(c.ending);
  });
  it.each(['en','ar'] as const)('lists an alert with its change in %s',locale=>{
    state.read.data=list([]);
    state.updates.data={items:[{id:'alert-1',watch_id:'watch-2',kind:'price',title:'Field watch',detail:{from_minor:600000,to_minor:500001},sample:false,event_time:'2026-11-29T10:00:00Z',read:false,revision:1}],total:1,unread:1,offset:0,limit:10};
    const html=render(locale),c=copy[locale];
    expect(html).toContain(c.updates);expect(html).toContain(c.changedPrice);expect(html).toContain(c.clear);
  });
  it.each(['en','ar'] as const)('hides all retained private information after denial in %s',locale=>{
    state.read.data=list([watch({title:'private retained title'})],987654);
    state.read.error=new ApiError(403,'denied','');state.read.isError=true;
    const html=render(locale);
    expect(html).toContain(copy[locale].denied);expect(html).not.toContain('private retained title');expect(html).not.toContain('987,654');
  });
  it.each(['en','ar'] as const)('provides sign-in, loading, empty and retry recovery in %s',locale=>{
    state.session=false;expect(render(locale)).toContain(copy[locale].signInAction);
    state.session=true;state.read.isPending=true;expect(render(locale)).toContain(copy[locale].loading);
    state.read.isPending=false;state.read.data=list([]);expect(render(locale)).toContain(copy[locale].empty);
    state.read.error=new ApiError(503,'unavailable','');state.read.isError=true;expect(render(locale)).toContain(copy[locale].retry);
  });
});
