import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { BusinessInboxContent, InboxContent, noticeAction, noticePath, type BusinessInboxContentProps, type InboxContentProps, type OpenState } from '../../../../web/features/inbox/content';
import en from '../../../../web/features/inbox/en.json';
import ar from '../../../../web/features/inbox/ar.json';
import { businessInboxRead, careJobBusinesses, inboxRead, noticePreferencesRead } from '../../../../web/features/inbox/reads';
const {request}=vi.hoisted(()=>({request:vi.fn(async()=>({}))}));
vi.mock('@/features/identity/session',()=>({authenticatedRequest:request}));

const noop=()=>{};
const base:InboxContentProps={locale:'en',scope:'personal-one',status:'ready',pending:false,failed:false,refreshing:false,hasPrevious:false,onRefresh:noop,onPrevious:noop,onNext:noop,onPreference:noop,onMark:noop,onOpen:noop,onRetry:noop};
const draw=(props:Partial<InboxContentProps>)=>renderToStaticMarkup(<InboxContent {...base} {...props}/>);
describe('canonical inbox presentation',()=>{
  it('binds the shared read key and request to current access and exact cursor',async()=>{
    const signal=new AbortController().signal;
    const notices=inboxRead('personal-scope','next cursor');
    expect(notices.key).toEqual(['inbox','personal-scope','notices','next cursor']);
    expect(notices.warm).toBe('open-only');
    await notices.ask(signal);
    expect(request).toHaveBeenLastCalledWith('/api/web/v1/communications/v1/inbox?cursor=next%20cursor',{signal,accessFingerprint:'personal-scope'});
    await noticePreferencesRead('personal-scope').ask(signal);
    expect(request).toHaveBeenLastCalledWith('/api/web/v1/communications/v1/inbox/preferences',{signal,accessFingerprint:'personal-scope'});
  });
  it('renders recovery and waiting states in both languages',()=>{
    for(const locale of ['en','ar'] as const){
      const copy=locale==='ar'?ar:en;
      expect(draw({locale,status:'loading'})).toContain(copy.loading);
      expect(draw({locale,status:'denied'})).toContain(copy.accessDeniedBody);
      expect(draw({locale,status:'unavailable'})).toContain(copy.unavailableBody);
      expect(draw({locale,pending:true})).toContain(copy.pending);
      expect(draw({locale,failed:true})).toContain(copy.retrySameAction);
      expect(draw({locale,data:{items:[],unread_count:0,total_count:0,next_cursor:null}})).toContain(copy.emptyInboxBody);
    }
  });
  it('uses server totals and a bounded real page without mounting all records',()=>{
    const items=Array.from({length:20},(_,index)=>({id:`notice-${index}`,kind:'outbid' as const,resource_id:'سجل طويل Mixed Latin ⌚ '+String(index),resource_revision:null,event_time:'2026-11-17T10:00:00Z',read_at:null,cleared_at:null,revision:1,required:true,sample:true,destination:'/v1/inbox/destination'}));
    const html=draw({data:{items,unread_count:1,total_count:1000,next_cursor:'next-page'}});
    expect(html).toContain('1,000');expect((html.match(/<article/g)??[]).length).toBe(20);
    expect(html).toContain(en.loadMore);expect(html).toContain(en.markRead);expect(html).toContain(en.clearNotice);
    // A notice names what happened; the raw record reference stays off the page.
    expect(html).toContain(en.outbid);expect(html).not.toContain('سجل طويل Mixed Latin ⌚');expect(html).not.toContain('<main');
    const arabic=draw({locale:'ar',data:{items:items.slice(0,1),unread_count:1,total_count:1,next_cursor:null}});
    expect(arabic).toContain(ar.markRead);expect(arabic).toContain(ar.clearNotice);expect(arabic).toContain(ar.outbid);expect(arabic).not.toContain('سجل طويل');
  });
  it('keeps retained notices during failed refresh and hides them on denied access',()=>{
    const data={items:[{id:'private-record',kind:'payment_required' as const,resource_id:'private-order',resource_revision:3,event_time:'2026-11-17T10:00:00Z',read_at:null,cleared_at:null,revision:1,required:true,sample:false,destination:null}],unread_count:1,total_count:1,next_cursor:null};
    expect(draw({data,status:'unavailable',refreshing:true})).toContain('notice-private-record');
    expect(draw({data,status:'denied'})).not.toContain('notice-private-record');
    expect(draw({data})).toContain(en.linkUnavailable);
  });
});


describe('unresolved inbox operations',()=>{
  it('retains a lost command across unrelated actions and retries its exact request',async()=>{
    const {InboxRecovery}=await import('../../../../web/features/inbox/recovery');
    const recovery=new InboxRecovery();
    const body={expected_revision:7},key='original-reference';
    const send=vi.fn().mockRejectedValueOnce(new Error('Response unavailable')).mockResolvedValueOnce(undefined);
    const original=()=>send({body,key});
    const unrelated=vi.fn(async()=>{});
    expect(await recovery.run(original)).toBe('uncertain');
    expect(await recovery.run(unrelated)).toBe('blocked');
    expect(unrelated).not.toHaveBeenCalled();
    expect(recovery.current).toBe(original);
    expect(await recovery.run(recovery.current!)).toBe('confirmed');
    expect(send.mock.calls).toEqual([[{body,key}],[{body,key}]]);
    expect(recovery.current).toBeNull();
    expect(await recovery.run(unrelated)).toBe('confirmed');
  });
  it('disables unrelated controls while keeping recovery available',()=>{
    const html=draw({failed:true,hasPrevious:true,preferences:{optional_enabled:true,revision:1},data:{items:[{id:'one',kind:'outbid',resource_id:'watch',resource_revision:1,event_time:'2026-11-17T10:00:00Z',read_at:null,cleared_at:null,revision:1,required:true,sample:false,destination:'/buyer'}],unread_count:1,total_count:1,next_cursor:'next'}});
    for(const label of [en.markRead,en.clearNotice,en.bidAgain,en.previousPage,en.loadMore]){
      const button=(html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)??[]).find(value=>value.includes('>'+label+'</span>'));
      expect(button).toContain('disabled=');
    }
    const retry=(html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)??[]).find(value=>value.includes('>'+en.retrySameAction+'</span>'));
    expect(retry).toBeDefined();expect(retry).not.toContain('disabled=');
  });
});

 describe('definitive command refusal',()=>{
   it('releases a stale revision and permits a current action',async()=>{
     const {InboxRecovery}=await import('../../../../web/features/inbox/recovery');
     const {ApiError}=await import('../../../../web/lib/api/client');
     for(const status of [400,401,403,404,409,410,422]){
       const recovery=new InboxRecovery();
       const stale=vi.fn(async()=>{throw new ApiError(status,'stale_revision','refusal');});
       expect(await recovery.run(stale)).toBe('refused');
       expect(recovery.current).toBeNull();
       const current=vi.fn(async()=>{});
       expect(await recovery.run(current)).toBe('confirmed');
       expect(current).toHaveBeenCalledOnce();
     }
   });
   it('retains the exact command when service availability is uncertain',async()=>{
     const {InboxRecovery}=await import('../../../../web/features/inbox/recovery');
     const {ApiError}=await import('../../../../web/lib/api/client');
     const recovery=new InboxRecovery();
     const action=vi.fn().mockRejectedValueOnce(new ApiError(503,'unavailable','')).mockResolvedValueOnce(undefined);
     expect(await recovery.run(action)).toBe('uncertain');
     expect(recovery.current).toBe(action);
     expect(await recovery.run(action)).toBe('confirmed');
   });
   it('provides current-state recovery in both languages without blocking commands',()=>{
     for(const locale of ['en','ar'] as const){
       const copy=locale==='ar'?ar:en;
       const html=draw({locale,refused:true});
       expect(html).toContain(copy.actionRefusedBody);
       expect(html).not.toContain(copy.retrySameAction);
     }
   });
 });
describe('notice destinations and the first failed read',()=>{
  it('keeps a notice that is opening, was not reached or is not served to its own row',()=>{
    const notice=(id:string)=>({id,kind:'outbid' as const,resource_id:'watch',resource_revision:1,event_time:'2026-11-17T10:00:00Z',read_at:null,cleared_at:null,revision:1,required:true,sample:false,destination:'/watches/2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c'});
    const data={items:[notice('first'),notice('second')],unread_count:2,total_count:2,next_cursor:null};
    const buttons=(html:string,label:string)=>(html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)??[]).filter(value=>value.includes('>'+label+'</span>'));
    for(const locale of ['en','ar'] as const){
      const copy=locale==='ar'?ar:en;
      const unreached=draw({locale,data,opens:new Map<string,OpenState>([['first','unreached']])});
      expect(unreached.split(copy.openFailed)).toHaveLength(2);
      expect(buttons(unreached,copy.bidAgain)).toHaveLength(2);
      for(const button of [...buttons(unreached,copy.bidAgain),...buttons(unreached,copy.clearNotice)])expect(button).not.toContain('disabled=');
      expect(unreached).not.toContain(copy.retrySameAction);
      const unserved=draw({locale,data,opens:new Map<string,OpenState>([['first','unserved']])});
      expect(unserved.split(copy.linkUnavailable)).toHaveLength(2);
      expect(buttons(unserved,copy.bidAgain)).toHaveLength(1);
      expect(unserved).not.toContain(copy.openFailed);
      const [opening,other]=buttons(draw({locale,data,opens:new Map<string,OpenState>([['first','opening']])}),copy.bidAgain);
      expect(opening).toContain('aria-busy="true"');expect(other).not.toContain('disabled=');
    }
  });
  it('opens each notice on its own page and a reservation on its order',()=>{
    expect(noticePath('/buying?reservation_id=0a000000-0000-4000-8000-00000000000a')).toBe('/checkout/0a000000-0000-4000-8000-00000000000a');
    expect(noticePath('/watches/2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c')).toBe('/watches/2b3c4d5e-6f70-4a81-9b2c-3d4e5f6a7b8c');
    expect(noticePath('/prices?quote_id=8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a')).toBe('/prices?quote_id=8d9e0f1a-2b3c-4d4e-9f5a-6b7c8d9e0f1a');
    expect(noticePath('/buyer')).toBe('/buyer');
    expect(noticePath('/seller/verification')).toBe('/seller/verification');
    expect(noticePath('/operations/verification')).toBe('/operations/verification');
    for(const url of ['/Operations/Verification','/buying?reservation_id=0A000000-0000-4000-8000-00000000000A','/elsewhere/record','/operations/no-such-record','/watches/listing-one','/buying?reservation_id=not-an-order','/prices'])expect(noticePath(url)).toBeNull();
  });
  it('names the one direct action for each notice kind',()=>{
    for(const copy of [en,ar]){
      expect(noticeAction('outbid',copy)).toBe(copy.bidAgain);
      expect(noticeAction('payment_required',copy)).toBe(copy.payNow);
      expect(noticeAction('reservation_ready',copy)).toBe(copy.payNow);
      expect(noticeAction('quote_ready',copy)).toBe(copy.openFeePreview);
      expect(noticeAction('bid_accepted',copy)).toBe(copy.openWatch);
      expect(noticeAction('case_update',copy)).toBe(copy.openRecord);
    }
  });
  it('opens offer notices on the offers page, a shop\'s own offers for a shop seller',()=>{
    expect(noticePath('/offers')).toBe('/offers');
    expect(noticePath('/offers?organization_id=4c000000-0000-4000-8000-00000000004c')).toBe('/offers?organization_id=4c000000-0000-4000-8000-00000000004c');
    for(const url of ['/offers?organization_id=not-a-shop','/offers?listing=4c000000-0000-4000-8000-00000000004c','/offers/4c000000-0000-4000-8000-00000000004c'])expect(noticePath(url)).toBeNull();
    for(const copy of [en,ar])for(const kind of ['offer_received','offer_accepted','offer_declined','offer_countered'] as const){
      expect(noticeAction(kind,copy)).toBe(copy.openOffers);
      expect(copy[kind]).toBeTruthy();
    }
    expect(new Set(['offer_received','offer_accepted','offer_declined','offer_countered'].map(kind=>ar[kind as keyof typeof ar])).size).toBe(4);
  });
  it('holds the switch while its settings cannot load, even after an earlier answer',()=>{
    for(const locale of ['en','ar'] as const){
      const copy=locale==='ar'?ar:en;
      const data={items:[],unread_count:0,total_count:0,next_cursor:null};
      const toggle=(html:string)=>(html.match(/<input\b[^>]*role="switch"[^>]*>/g)??[]).join('');
      const preferences={optional_enabled:true,revision:1};
      const loaded=toggle(draw({locale,data,preferences}));
      expect(loaded).toContain('role="switch"');expect(loaded).not.toContain('disabled=');
      const failed=draw({locale,data,preferences,preferencesUnavailable:true});
      expect(toggle(failed)).toContain('disabled=');
      expect(failed).toContain(copy.preferencesUnavailable);
    }
  });
  it('shows only the message and the retry while the inbox has never loaded',()=>{
    for(const locale of ['en','ar'] as const){
      const copy=locale==='ar'?ar:en;
      const html=draw({locale,status:'unavailable'});
      expect(html).toContain(copy.unavailableBody);
      expect(html).toContain(copy.retry);
      expect(html).not.toContain(copy.total);
      expect(html).not.toContain(copy.loadMore);
      expect(html).not.toContain(copy.previousPage);
      expect(html).not.toContain(copy.refreshInbox);
      expect(html).not.toContain('role="switch"');
      expect(html).not.toContain(copy.myReports);
      // A later page that fails keeps the way back.
      const later=draw({locale,status:'unavailable',hasPrevious:true});
      expect(later).toContain(copy.unavailableBody);
      expect(later).toContain(copy.previousPage);
    }
  });
});

describe('business inbox',()=>{
  const business:BusinessInboxContentProps={locale:'en',scope:'staff-one',organizationId:'00000000-0011-4000-8000-000000000001',ordinal:null,status:'ready',pending:false,failed:false,refreshing:false,hasPrevious:false,onRefresh:noop,onPrevious:noop,onNext:noop,onMark:noop,onRetry:noop};
  const drawBusiness=(props:Partial<BusinessInboxContentProps>)=>renderToStaticMarkup(<BusinessInboxContent {...business} {...props}/>);
  const chosen={id:'business-notice',organization_id:business.organizationId,kind:'business_chosen' as const,resource_id:'care-choice-record',resource_revision:2,event_time:'2026-11-17T10:00:00Z',read_at:null,cleared_at:null,revision:1};
  it('shows a section only for businesses the session may act for on care jobs',()=>{
    // Regression for BE-14: business staff had nowhere to see that a customer chose their business.
    expect(careJobBusinesses([
      {organization_id:'b-business',permissions:['business.jobs.write','business.profile.read']},
      {organization_id:'viewer-only',permissions:['business.profile.read']},
      {organization_id:'a-business',permissions:['business.jobs.write']},
      {organization_id:'b-business',permissions:['business.jobs.write']},
    ])).toEqual(['a-business','b-business']);
    expect(careJobBusinesses([])).toEqual([]);
  });
  it('binds the business read to current access, the business and the exact cursor',async()=>{
    const signal=new AbortController().signal;
    const read=businessInboxRead('staff-scope',business.organizationId,'next cursor');
    expect(read.key).toEqual(['inbox','staff-scope','business',business.organizationId,'next cursor']);
    expect(read.warm).toBe('open-only');
    await read.ask(signal);
    expect(request).toHaveBeenLastCalledWith(`/api/web/v1/communications/v1/inbox/businesses/${business.organizationId}?cursor=next%20cursor`,{signal,accessFingerprint:'staff-scope'});
  });
  it('draws the chosen-business notice with the shared notice parts in both languages and leads to care jobs',()=>{
    for(const locale of ['en','ar'] as const){
      const copy=locale==='ar'?ar:en;
      const html=drawBusiness({locale,data:{organization_id:business.organizationId,items:[chosen],unread_count:1,total_count:1,next_cursor:null}});
      expect(html).toContain(copy.businessInboxTitle);expect(html).toContain(copy.businessInboxIntro);
      expect(html).toContain(copy.business_chosen);expect(html).toContain(copy.teamNotice);
      expect(html).toContain(copy.markRead);expect(html).toContain(copy.clearNotice);
      expect(html).toContain(copy.openCareJobs);expect(html).toContain(`href="/${locale}/business/work?organization_id=${business.organizationId}"`);
      expect(html).not.toContain('care-choice-record');expect(html.replace(/href="[^"]*"/g,'')).not.toContain(business.organizationId);
      expect(html).not.toContain(copy.openRecord);expect(html).not.toContain(copy.linkUnavailable);
      expect(html).not.toContain('>'+copy.businessNumber+' <span');
      expect(drawBusiness({locale,data:{organization_id:business.organizationId,items:[],unread_count:0,total_count:0,next_cursor:null}})).toContain(copy.businessEmptyBody);
    }
    const second=drawBusiness({ordinal:2});
    expect(second).toContain('>'+en.businessNumber+' <span class="bt-number">2</span>');
    expect(second).not.toContain(business.organizationId);
    const items={organization_id:business.organizationId,items:[chosen],unread_count:1,total_count:1,next_cursor:null};
    expect(drawBusiness({data:items})).toContain('A customer chose your business in Official care');
    const arabic=drawBusiness({locale:'ar',data:items});
    expect(arabic).toContain('اختار عميل مؤسستك في العناية الرسمية');
    expect(arabic).not.toContain('A customer chose');expect(arabic).not.toContain('business_chosen');
  });
  it('hides business notices when access is denied and keeps them through a failed refresh',()=>{
    const data={organization_id:business.organizationId,items:[chosen],unread_count:1,total_count:1,next_cursor:null};
    const denied=drawBusiness({data,status:'denied'});
    expect(denied).toContain(en.businessDeniedBody);expect(denied).not.toContain(en.business_chosen);
    expect(drawBusiness({data,status:'unavailable',refreshing:true})).toContain(en.business_chosen);
    const read=drawBusiness({data:{...data,items:[{...chosen,read_at:'2026-11-17T11:00:00Z',revision:2}],unread_count:0}});
    expect(read).not.toContain('>'+en.markRead+'</span>');expect(read).toContain(en.clearNotice);
  });
  it('blocks other business commands while one is unresolved and keeps its retry available',()=>{
    const html=drawBusiness({failed:true,hasPrevious:true,data:{organization_id:business.organizationId,items:[chosen],unread_count:1,total_count:1,next_cursor:'next'}});
    const buttons=html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g)??[];
    for(const label of [en.markRead,en.clearNotice,en.previousPage,en.loadMore]){
      expect(buttons.find(value=>value.includes('>'+label+'</span>'))).toContain('disabled=');
    }
    expect(buttons.find(value=>value.includes('>'+en.retrySameAction+'</span>'))).not.toContain('disabled=');
  });
});
