import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { createElement } from 'react';
import fixtures from '../../../packages/contracts-comms/seller-workspace/fixtures.json';
const state = vi.hoisted(()=>({locale:'en' as 'en'|'ar',fingerprint:'current',error:null as unknown,data:null as unknown,catalog:null as unknown}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:state.fingerprint})}));
vi.mock('next/navigation',()=>({useSearchParams:()=>new URLSearchParams(),usePathname:()=>'/en/seller/dashboard',useRouter:()=>({push:vi.fn(),refresh:vi.fn()})}));
vi.mock('./reads',async()=>({...await vi.importActual('./reads'),useCurrentListings:()=>({data:state.catalog,error:null,isError:false,isFetching:false})}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({data:state.data?{state:'authorized',value:state.data}:undefined,error:state.error,isError:!!state.error,isFetching:false,refetch:vi.fn()})}));
vi.mock('@/lib/page-speed/arrival',()=>({AnswerArrival:({children}:{children:unknown})=>children}));
import View, { recordHref } from './view';
import type { Summary, SummaryRow } from '@contracts/contracts-comms/seller-workspace';
const row = fixtures.success.items[0] as SummaryRow;
function answer() {
  return {schema_version:2,actor_id:row.seller_id,organization_id:null,as_of:'2026-11-16T12:00:00Z',
    sections:Object.fromEntries(['listings','bids','offers','questions','sales'].map(name=>[name,
      name === 'bids' ? {state:'unavailable',data:null as Summary|null} : {state:'available',data:fixtures.success as Summary|null}]))};
}
describe('workspace presentation',()=>{
  it.each(['en','ar'] as const)('renders independent cards and verified totals in %s',locale=>{
    state.locale=locale;state.data=answer();state.error=null;
    const html=renderToStaticMarkup(createElement(View));
    expect(html).toContain(locale === 'en' ? 'Source unavailable' : 'المصدر غير متاح');
    expect(html).toContain(locale === 'en' ? '1,000' : '١٬٠٠٠');
    expect(html).toContain(row.title);
    expect(html).toContain('expected_revision=1');
  });
  it('keeps pending reference without an executable link',()=>{
    state.locale='en';const data=answer();
    data.sections.listings.data=fixtures.lost_response as Summary;
    state.data=data;
    const html=renderToStaticMarkup(createElement(View));
    expect(html).toContain(fixtures.lost_response.items[0].operation_id);
    expect(html).not.toContain(`/seller/listings/${row.id}?`);
  });
  it('links scoped records to the owned action screen',()=>{
    expect(recordHref('offers',row,'ar',null)).toContain('/ar/seller/dashboard?');
    expect(recordHref('questions',row,'ar',null)).toContain('section=questions');
    expect(recordHref('listings',row,'ar','selected')).toContain('organization_id=selected');
    expect(recordHref('bids',row,'en',null)).toContain('section=bids');
  });
  it('renders real catalog counts and paging controls',()=>{
    state.catalog={items:[{id:row.id,revision:1,status:'published',is_demo:true,facts:{brand:'ساعة ⌚',model:'Model',reference:'Reference'}}],counts:{draft:0,published:1000,publication_pending:1},next_cursor:row.id};
    state.data=answer();state.locale='en';
    const html=renderToStaticMarkup(createElement(View));
    expect(html).toContain('ساعة ⌚');
    expect(html).toContain('Live: 1,000');
    expect(html).toContain('Synthetic demonstration');
    expect(html).toContain('Next page');
    state.catalog=null;
  });
  it('renders malformed catalog data as unavailable',()=>{
    state.catalog={items:[{id:row.id}],counts:{draft:0,published:1,publication_pending:0},next_cursor:null};
    state.data=null;
    const html=renderToStaticMarkup(createElement(View));
    expect(html).toContain('Source unavailable');
    state.catalog=null;
  });
  it('removes private cards when access is absent',()=>{
    state.fingerprint='';state.data=answer();
    const html=renderToStaticMarkup(createElement(View));
    expect(html).not.toContain(row.title);
    expect(html).toContain('Access unavailable');
    state.fingerprint='current';
  });
});
