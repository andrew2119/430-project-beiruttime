import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import source from '../../../../packages/contracts-identity/public-profile/fixtures/success-response.v1.json';
import { validateProfile } from '../../../../web/features/seller-profile/validate';
import { copy } from '../../../../web/features/seller-profile/copy';
const mounted=vi.hoisted(()=>({locale:'en',cases:[] as {id:string}[],target:undefined as unknown,query:{data:undefined as unknown,error:undefined as unknown,isPending:false,isFetching:false,isError:false,refetch:()=>{}}}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>mounted.locale}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>mounted.query}));
vi.mock('@/features/seller-profile/read',()=>({useSellerRefresh:()=>{},useSellerRead:()=>mounted.query,useOpenCases:(target:unknown)=>{mounted.target=target;return target?mounted.cases:[];}}));
vi.mock('../../../../web/features/seller-profile/stock',()=>({SellerStock:({id}:{id:string})=><section data-stock={id}/>}));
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
 it.each(['en','ar'])('shows what the seller is and claims no history it does not have in %s',locale=>{
  mounted.locale=locale;
  mounted.query={...mounted.query,data:{...source,sales:{state:'unavailable',released_count:null},reviews:{state:'unavailable',distribution:null}},error:undefined,isPending:false,isFetching:false};
  const html=renderToStaticMarkup(<SellerProfile id="seller-1"/>);
  expect(html).toContain(locale==='ar'?'بائع فردي':'Private seller');
  expect(html).not.toContain(source.identity.name);
  expect(html).toContain(locale==='ar'?'لا تُعرض المبيعات المكتملة':'Completed sales and buyer reviews are not shown here yet');
  expect(html).not.toContain(locale==='ar'?'لا توجد مبيعات مكتملة بعد':'No completed sales yet');
  expect(html).not.toContain('sample-read-1');
  expect(html).toContain('data-stock="seller-1"');
 });
 it.each(['en','ar'])('does not publish a private seller name in %s',locale=>{
  mounted.locale=locale;
  mounted.query={...mounted.query,error:undefined,isError:false,isPending:false,isFetching:false,data:{...source,identity:{...source.identity,kind:'private',name:'Mouawad',city:'Zahle',verification:'private_seller_approved',logo:null,banner:null}}};
  const html=renderToStaticMarkup(<SellerProfile id="seller-1"/>);
  expect(html).toContain(locale==='ar'?'بائع فردي':'Private seller');
  expect(html).not.toContain('Mouawad');
  expect(html).not.toContain('Zahle');
 });
 it.each(['en','ar'] as const)('shows staff the first open case on this seller, and nothing without one, in %s',locale=>{
  mounted.locale=locale;
  mounted.query={...mounted.query,data:source,error:undefined,isError:false,isPending:false,isFetching:false};
  const render=()=>renderToStaticMarkup(<SellerProfile id="seller-1"/>);
  const written=(words:string)=>words.replaceAll('&','&amp;');
  mounted.cases=[];
  expect(render()).not.toContain('discovery-case-strip');
  expect(mounted.target).toEqual({kind:'user',id:'seller-1'});
  mounted.cases=[{id:'case-1'}];
  const one=render();
  expect(one).toContain(`href="/${locale}/operations/moderation?case=case-1"`);
  expect(one).toContain(written(copy[locale].caseStripOne));
  mounted.cases=[{id:'case-1'},{id:'case-2'}];
  expect(render()).toContain(written(copy[locale].caseStripMany.split('{n}')[0]!));
  // A seller that cannot be read is not looked up, so no strip shows.
  mounted.query={...mounted.query,data:undefined,error:new ApiError(503,'unavailable','read-1'),isError:true};
  expect(render()).not.toContain('discovery-case-strip');
  expect(mounted.target).toBeNull();
  mounted.cases=[];
 });
 it('accepts a brand business',()=>{
  const brand={...source,identity:{...source.identity,kind:'brand',verification:'brand_business_verified'}};
  expect(validateProfile(brand,'seller-1',1).identity?.kind).toBe('brand');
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
 it.each(['en','ar'])('offers the way on when the seller is hidden, and a retry when the read fails, in %s',locale=>{
  mounted.locale=locale;
  mounted.query={...mounted.query,data:undefined,error:new ApiError(403,'forbidden','read-1'),isPending:false,isFetching:false,isError:true};
  const hidden=renderToStaticMarkup(<SellerProfile id="seller-1"/>);
  expect(hidden).toContain(`href="/${locale}/watches"`);
  expect(hidden).not.toContain('data-stock');
  mounted.query={...mounted.query,error:new ApiError(503,'unavailable','read-1')};
  const failed=renderToStaticMarkup(<SellerProfile id="seller-1"/>);
  expect(failed).toContain(locale==='ar'?'حاول مجدداً':'Try again');
  expect(failed).not.toContain(source.identity.name);
  expect(failed).not.toContain('read-1');
 });
});
