import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import source from '../../../../packages/contracts-identity/public-profile/fixtures/success-response.v1.json';
import served from '../../../../packages/contracts-identity/public-profile/fixtures/listings-unavailable-response.v1.json';
import { validateProfile } from '../../../../web/features/seller-profile/validate';
const mounted=vi.hoisted(()=>({locale:'en',query:{data:undefined as unknown,error:undefined as unknown,isPending:false,isFetching:false,isError:false,refetch:()=>{}}}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>mounted.locale}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>mounted.query}));
vi.mock('@/features/seller-profile/read',()=>({useSellerRefresh:()=>{},useSellerRead:()=>mounted.query}));
import SellerProfile from '../../../../web/features/seller-profile/view';
import { ApiError } from '../../../../web/lib/api/client';

describe('public seller response boundary',()=>{
 it('accepts the versioned empty history fixture',()=>{
  expect(validateProfile(source,'seller-1',1).sales.released_count).toBe(0);
 });
 it('rejects cross-subject, page and version responses',()=>{
  expect(()=>validateProfile(source,'other',1)).toThrow();
  expect(()=>validateProfile(source,'seller-1',1,'another-read')).toThrow();
  expect(validateProfile(source,'seller-1',1,'sample-read-1')).toEqual(source);
  expect(()=>validateProfile(source,'seller-1',2)).toThrow();
  expect(()=>validateProfile({...source,schema_version:'unknown'},'seller-1',1)).toThrow();
 });
 it('rejects malformed counts, dates and private assets',()=>{
  for (const change of [{sales:{state:'ready',released_count:-1}},{identity:{...source.identity,member_since:'invalid'}},{identity:{...source.identity,logo:'/media/logo.png'}}]) {
   expect(()=>validateProfile({...source,...change},'seller-1',1)).toThrow();
  }
 });
 it.each(['en','ar'])('renders honest empty history and unavailable reviews in %s',locale=>{
  mounted.locale=locale;
  mounted.query={...mounted.query,data:{...source,reviews:{state:'unavailable',distribution:null}},error:undefined,isPending:false,isFetching:false};
  const html=renderToStaticMarkup(<SellerProfile id="seller-1"/>);
  expect(html).toContain(locale==='ar'?'لا يوجد سجل مبيعات محررة':'No released-sale history');
  expect(html).toContain(locale==='ar'?'المعلومات غير متاحة':'Information unavailable');
  expect(html).not.toContain(locale==='ar'?'لا توجد تقييمات':'No reviews');
 });
 it.each(['en','ar'])('uses canonical loading and page composition in %s',locale=>{
  mounted.locale=locale;
  mounted.query={...mounted.query,data:undefined,error:undefined,isError:false,isPending:true,isFetching:true};
  expect(renderToStaticMarkup(<SellerProfile id="seller-1"/>)).toContain('bt-page-wait');
  mounted.query={...mounted.query,data:source,isPending:false,isFetching:false};
  const html=renderToStaticMarkup(<SellerProfile id="seller-1"/>);
  expect(html).toContain('bt-page-body');
  expect(html).toContain('aria-labelledby="page-title"');
 });
 it.each(['en','ar'])('preserves %s in listing destinations',locale=>{
  mounted.locale=locale;
  mounted.query={...mounted.query,error:undefined,isError:false,isPending:false,isFetching:false,data:{...source,listings:{state:'ready',items:[{id:'watch-1',title:'ساعة Watch ⌚'}],total:1,page:1,page_size:20}}};
  expect(renderToStaticMarkup(<SellerProfile id="seller-1"/>)).toContain(`href="/${locale}/watches/watch-1"`);
 });
 it.each(['en','ar'])('keeps header controls focusable through waiting and failure in %s',locale=>{
  mounted.locale=locale;
  for (const status of [
   {data:source,error:undefined,isPending:false,isFetching:false,isError:false},
   {data:undefined,error:undefined,isPending:true,isFetching:true,isError:false},
   {data:undefined,error:new ApiError(503,'unavailable','read-1'),isPending:false,isFetching:false,isError:true},
  ]) {
   mounted.query={...mounted.query,...status};
   const html=renderToStaticMarkup(<SellerProfile id="seller-1"/>);
   const header=html.slice(html.indexOf('<header'),html.indexOf('</header>'));
   expect(header.match(/<button /g)).toHaveLength(3);
   expect(header).not.toMatch(/<button[^>]*\sdisabled=/);

  }
 });
 it.each(['en','ar'])('shows the served profile with listings unavailable when catalog cannot be reached in %s',locale=>{
  mounted.locale=locale;
  const answer=validateProfile(served,'seller-1',1,'sample-read-1');
  mounted.query={...mounted.query,data:answer,error:undefined,isError:false,isPending:false,isFetching:false};
  const html=renderToStaticMarkup(<SellerProfile id="seller-1"/>);
  // The seller card stays; only the listings card says it cannot show listings right now.
  expect(html).toContain('Sample seller بائع ⌚');
  expect(html).toContain(locale==='ar'?'بائع خاص':'Private seller');
  expect(html).toContain(locale==='ar'?'الإعلانات المتاحة':'Available listings');
  expect(html.match(new RegExp(locale==='ar'?'المعلومات غير متاحة':'Information unavailable','g'))).toHaveLength(1);
  expect(html).toContain(locale==='ar'?'حاول مجدداً للتحقق من المعلومات الحالية.':'Try again to check current information.');
  // Nothing public for sales, reviews or city, so those are hidden rather than shown as placeholders.
  for (const hidden of locale==='ar'?['المبيعات المحررة','توزيع التقييمات','المدينة']:['Released sales','Review distribution','City']) expect(html).not.toContain(hidden);
 });
 it('shows the served profile with its listings when catalog answers',()=>{
  mounted.locale='ar';
  const answer=validateProfile({...served,listings:{state:'ready',items:[{id:'watch-1',title:'ساعة Watch ⌚'}],total:1,page:1,page_size:20}},'seller-1',1);
  mounted.query={...mounted.query,data:answer,error:undefined,isError:false,isPending:false,isFetching:false};
  const html=renderToStaticMarkup(<SellerProfile id="seller-1"/>);
  expect(html).toContain('href="/ar/watches/watch-1"');
  expect(html).not.toContain('المعلومات غير متاحة');
  expect(html).not.toContain('بائع فردي');
 });
 it('accepts absent public fields but still rejects malformed ones',()=>{
  expect(()=>validateProfile({...served,sales:{state:'ready',released_count:-1}},'seller-1',1)).toThrow();
  expect(()=>validateProfile({...served,reviews:{state:'ready',distribution:[1]}},'seller-1',1)).toThrow();
  expect(()=>validateProfile({...served,identity:{...served.identity,city:''}},'seller-1',1)).toThrow();
  expect(()=>validateProfile({...served,identity:{...served.identity,logo:'/media/logo.png'}},'seller-1',1)).toThrow();
 });
 it('renders stale and pending responses without the read reference',()=>{
  mounted.locale='en';
  mounted.query={...mounted.query,data:undefined,error:new ApiError(409,'stale','read-1'),isError:true};
  expect(renderToStaticMarkup(<SellerProfile id="seller-1"/>)).toContain('Information changed');
  mounted.query={...mounted.query,error:undefined,isError:false,data:{...source,state:'pending',identity:null}};
  const html=renderToStaticMarkup(<SellerProfile id="seller-1"/>);
  expect(html).toContain('Information pending');
  expect(html).not.toContain('sample-read-1');
 });
 it.each([['en','Newer information could not be checked. Showing what was last loaded.'],['ar','تعذّر التحقق من معلومات أحدث. نعرض آخر ما تم تحميله.']])('keeps the loaded seller on screen through a re-read and a failed re-read in %s',(locale,kept)=>{
  mounted.locale=locale;
  const answer=validateProfile({...served,operation_id:'3f1c9a2e-5b7d-4e8f-9a01-23456789abcd'},'seller-1',1);
  const uuid=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  for (const status of [
   {data:answer,error:undefined,isPending:false,isFetching:true,isError:false},
   {data:answer,error:new ApiError(503,'unavailable','read-2'),isPending:false,isFetching:false,isError:true},
  ]) {
   mounted.query={...mounted.query,...status};
   const html=renderToStaticMarkup(<SellerProfile id="seller-1"/>);
   expect(html).toContain('Sample seller بائع ⌚');
   expect(html).not.toMatch(uuid);
   expect(html.includes(kept)).toBe(status.isError);
   if (status.isFetching) expect(html).toContain('aria-busy="true"');
  }
 });
 it('replaces a loaded seller when a re-read is refused',()=>{
  mounted.locale='en';
  mounted.query={...mounted.query,data:validateProfile(served,'seller-1',1),error:new ApiError(403,'forbidden','read-3'),isPending:false,isFetching:false,isError:true};
  const html=renderToStaticMarkup(<SellerProfile id="seller-1"/>);
  expect(html).toContain('Profile unavailable to visitors');
  expect(html).not.toContain('Sample seller بائع ⌚');
 });
});
