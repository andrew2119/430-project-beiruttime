import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { LocaleContext } from '../../../../web/shell/locale-context';
import { Comparison } from '../../../../web/features/discovery/compare';
import SellerView from '../../../../web/features/discovery/seller-view';
import { SimilarWatches } from '../../../../web/features/discovery/similar';
import { WatchHistory } from '../../../../web/features/discovery/history';
import en from '../../../../web/features/discovery/en.json';
import ar from '../../../../web/features/discovery/ar.json';
import type { WatchDetail } from '../../../../packages/contracts-catalog/discovery';

const state=vi.hoisted(()=>({demo:true,empty:false,cursor:'',error:false,sales:0 as number|null,listings:null as unknown[]|null}));
vi.mock('react',async importOriginal=>({
  ...await importOriginal<typeof import('react')>(),
  useState:()=>[state.cursor,vi.fn()],
}));
vi.mock('@tanstack/react-query',()=>({
  useQueries:()=>[{data:watch(),isPending:false,isError:false}],
  useQuery:({queryKey}:{queryKey:unknown[]})=>({data:queryKey[2]==='watch'?watch():{items:state.empty?[]:state.listings??[watch()],next_cursor:null},isPending:false,isSuccess:!(queryKey[2]==='seller'&&state.error),isError:queryKey[2]==='seller'&&state.error}),
}));
// The views ask through the shared page reads; answer each kind of read the way the page would see it.
vi.mock('../../../../web/lib/page-speed/read',()=>{
  const answer=(read:{key:readonly unknown[]}|null)=>{
    const kind=read?.key[0], seller=kind==='discovery.seller-listings.v1';
    return {data:kind==='discovery.watch.v1'?watch():{items:state.empty?[]:state.listings??[watch()],next_cursor:null},isPending:false,isSuccess:!(seller&&state.error),isError:seller&&state.error};
  };
  return {usePageRead:answer,usePageReads:(reads:{key:readonly unknown[]}[])=>reads.map(answer)};
});
// The comparison table sits in a dialog; render its contents in place so it can be read here.
vi.mock('../../../../packages/ui/src/foundation/index',async original=>{
  const inline=({children}:{children:ReactNode})=>children;
  return {...await original<object>(),Dialog:inline,DialogContent:inline,ScrollRegion:inline};
});
function watch(): WatchDetail {
  return {id:'watch',revision:3,title:'Sample ⌚ ساعة',brand:'Sample',model:'Model',location:'Beirut',sale_mode:'fixed',sale_state:'available',price:{amount:'5000.00',currency:'USD'},thumbnail:null,published_at:'2026-01-01T00:00:00Z',ends_at:null,demo:state.demo,description:'',condition:'Declared',included_items:[],modified:false,modified_parts:[],photos:[],seller:{id:'seller',display_name:'Seller',kind:'private',completed_sales:state.sales,joined_at:null},assurance:{kind:'private_inspection',status:'unavailable'},history:[{occurred_at:'2026-01-01T00:00:00Z',summary_en:'Released record',summary_ar:'سجل مكتمل',user_note:'ملاحظة Watch ⌚'}],history_revision:1,history_next_cursor:'next'};
}
describe('public disclosures and history controls',()=>{
  for(const locale of ['en','ar'] as const) {
    it(`labels every demonstration result in ${locale}`,()=>{
      const t=locale==='ar'?ar:en;
      state.demo=true;state.empty=false;
      const views=[createElement(Comparison,{ids:['watch'],remove:()=>{}}),createElement(SellerView,{id:'watch'}),createElement(SimilarWatches,{id:'other',brand:'Sample'})];
      for(const view of views)expect(renderToStaticMarkup(createElement(LocaleContext,{value:locale},view))).toContain(t.demo);
      state.demo=false;
      for(const view of views)expect(renderToStaticMarkup(createElement(LocaleContext,{value:locale},view))).not.toContain(t.demo);
    });
    it(`labels seller facts with no available listings in ${locale}`,()=>{
      state.demo=true;state.empty=true;
      const html=renderToStaticMarkup(createElement(LocaleContext,{value:locale},createElement(SellerView,{id:'watch'})));
      expect(html).toContain((locale==='ar'?ar:en).demo);
      state.empty=false;
    });
    for(const result of ['error','empty'] as const) {
      it(`offers the first seller page after a continuation becomes ${result} in ${locale}`,()=>{
        const t=locale==='ar'?ar:en;
        state.cursor='expired-page';state.error=result==='error';state.empty=result==='empty';
        try {
          const html=renderToStaticMarkup(createElement(LocaleContext,{value:locale},createElement(SellerView,{id:'watch'})));
          expect(html).toContain(t.first);
          expect(html).toContain(result==='error'?t.retry:t.empty);
          expect(html).not.toContain(t.next);
          state.cursor='';
          const first=renderToStaticMarkup(createElement(LocaleContext,{value:locale},createElement(SellerView,{id:'watch'})));
          expect(first).not.toContain(t.first);
        } finally {
          state.cursor='';state.error=false;state.empty=false;
        }
      });
    }
    it(`leaves the watch being viewed out of the seller's other listings in ${locale}`,()=>{
      const t=locale==='ar'?ar:en;
      state.listings=[watch(),{...watch(),id:'other',title:'Other watch'}];
      try {
        const html=renderToStaticMarkup(createElement(LocaleContext,{value:locale},createElement(SellerView,{id:'watch'})));
        expect(html).toContain(t.sellerListings);
        expect(html).toContain(`/${locale}/watches/other`);
        expect(html).not.toContain(`/${locale}/watches/watch`);
        state.listings=[watch()];
        const alone=renderToStaticMarkup(createElement(LocaleContext,{value:locale},createElement(SellerView,{id:'watch'})));
        expect(alone).not.toContain(t.sellerListings);
        expect(alone).not.toContain(`/${locale}/watches/watch`);
      } finally {
        state.listings=null;
      }
    });
    it(`hides seller history lines that have no value in ${locale}`,()=>{
      const t=locale==='ar'?ar:en;
      state.sales=null;
      try {
        const html=renderToStaticMarkup(createElement(LocaleContext,{value:locale},createElement(SellerView,{id:'watch'})));
        expect(html).not.toContain(t.historyUnavailable);
        expect(html).not.toContain(t.sales);
        expect(html).not.toContain(t.joined);
        state.sales=4;
        expect(renderToStaticMarkup(createElement(LocaleContext,{value:locale},createElement(SellerView,{id:'watch'})))).toContain(t.sales);
      } finally {
        state.sales=0;
      }
    });
    it(`links similar results to the complete filtered search in ${locale}`,()=>{
      const html=renderToStaticMarkup(createElement(LocaleContext,{value:locale},createElement(SimilarWatches,{id:'other',brand:'Sample'})));
      expect(html).toContain(`/${locale}/watches?brand=Sample`);
      expect(html).toContain((locale==='ar'?ar:en).allSimilar);
    });
    it(`offers continuation and renders actual history in ${locale}`,()=>{
      const html=renderToStaticMarkup(createElement(LocaleContext,{value:locale},createElement(WatchHistory,{watch:watch()})));
      expect(html).toContain(locale==='ar'?'سجل مكتمل':'Released record');
      expect(html).not.toContain(locale==='ar'?'Released record':'سجل مكتمل');
      expect(html).toContain('ملاحظة Watch ⌚');
      expect(html).toContain((locale==='ar'?ar:en).next);
    });
  }
});
