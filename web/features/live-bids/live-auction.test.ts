import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import type { AuctionSnapshot } from '@contracts/contracts-catalog/discovery';
import { LocaleContext } from '@/shell/locale-context';
import LiveAuction from './live-auction';
import type { CloseResult } from './outcome';
import en from '../discovery/en.json';
import ar from '../discovery/ar.json';
import bidEn from '../auction-management/en.json';
import bidAr from '../auction-management/ar.json';

// The panel's state in render order: snapshot, connection, server clock, now.
const harness=vi.hoisted(()=>({values:[] as unknown[],position:0}));
vi.mock('react',async original=>{
  const react=await original<typeof import('react')>();
  return {...react,useEffect:()=>{},useState:(initial:unknown)=>harness.position<harness.values.length?[harness.values[harness.position++],()=>{}]:react.useState(initial)};
});
vi.mock('@/lib/page-speed/provider',()=>({usePageReadScope:()=>({key:'public',client:new QueryClient()})}));
const snapshot:AuctionSnapshot={auction_id:'auction',listing_id:'watch',revision:7,last_sequence:1,current_price:{amount:'4300.00',currency:'USD'},server_time:'2026-01-01T00:02:00Z',ends_at:'2026-01-01T00:01:00Z',end_version:3,status:'ended',bids:[{sequence:1,bidder_label:'Bidder A19F',amount:{amount:'4300.00',currency:'USD'},accepted_at:'2026-01-01T00:00:00Z'}],history_truncated:false};
function render(locale:'en'|'ar',value:AuctionSnapshot,result?:CloseResult) {
  harness.values=[value,'connected',{serverMs:Date.parse(value.server_time),receivedAt:0,roundTripMs:0},0];harness.position=0;
  const client=new QueryClient();
  if(result)client.setQueryData(['discovery','public','auction-result',value.auction_id],result);
  return renderToStaticMarkup(createElement(QueryClientProvider,{client},createElement(LocaleContext,{value:locale},createElement(LiveAuction,{listingId:'watch'}))));
}

describe('live auction panel',()=>{
  for(const locale of ['en','ar'] as const) {
    it(`says an ended auction has ended and shows its final bid in ${locale}`,()=>{
      const t=locale==='ar'?ar:en,copy=locale==='ar'?bidAr:bidEn;
      const html=render(locale,snapshot);
      expect(html).toContain(`role="status" class="discovery-help">${t.ended}</p>`);
      expect(html).not.toContain(copy.liveStatus);
      expect(html).toContain(t.finalPrice);
      expect(html).not.toContain(t.currentPrice);
    });
    it(`says what an ended auction came to in ${locale}`,()=>{
      const t=locale==='ar'?ar:en,figure={closing_minor:430000,currency:'USD'};
      const sold=render(locale,snapshot,{status:'closed',...figure});
      expect(sold).toContain(`<strong>${t.outcomeSold}</strong>`);
      expect(sold).toContain(t.outcomeSoldBody.split('{price}')[0]);
      const unsold=render(locale,snapshot,{status:'no_sale',reason:'reserve_not_met',...figure});
      expect(unsold).toContain(`<strong>${t.outcomeNoSale}</strong>`);
      expect(unsold).not.toContain(t.outcomeSoldBody.split('{price}')[0]);
      expect(render(locale,snapshot,{status:'allocation_denied',...figure})).toContain(t.outcomeReview);
      expect(render(locale,{...snapshot,status:'open',ends_at:'2026-01-01T00:05:00Z'},{status:'closed',...figure})).not.toContain(t.outcomeSold);
    });
    it(`keeps the live line and the current bid on an open auction in ${locale}`,()=>{
      const t=locale==='ar'?ar:en,copy=locale==='ar'?bidAr:bidEn;
      const html=render(locale,{...snapshot,status:'open',ends_at:'2026-01-01T00:05:00Z'});
      expect(html).toContain(`role="status" class="discovery-help">${copy.liveStatus}</p>`);
      expect(html).toContain(t.currentPrice);
      // The price is a still figure that rolls once a new bid changes it, written as the bid history writes it.
      expect(html).toContain(`<span class="bt-number-flow-run">${locale==='ar'?'٤٬٣٠٠٫٠٠ USD':'4,300.00 USD'}</span>`);
    });
    it(`writes every time and the countdown in the digits its prices use in ${locale}`,()=>{
      const t=locale==='ar'?ar:en;
      const html=render(locale,{...snapshot,status:'scheduled',starts_at:'2026-01-01T00:03:00Z',ends_at:'2026-01-01T00:05:00Z'});
      const times=[...html.matchAll(/<time[^>]*>([^<]*)<\/time>/g)].map(match=>match[1]);
      const left=html.split(`${t.remaining}</p><strong>`)[1]?.split('</strong>')[0].replace(/<[^>]+>/g,'');
      const price=html.split(`${t.currentPrice}</p><strong>`)[1]?.split('</strong>')[0].replace(/<[^>]+>/g,'');
      if(locale==='en') {
        expect(times).toEqual(['Jan 1, 2026, 2:05 AM','Jan 1, 2026, 2:03 AM','Jan 1, 2:00:00 AM']);
        expect(left).toBe('00:03:00');
        expect(price).toBe('4,300.00 USD');
      } else {
        expect(times).toHaveLength(3);
        for(const text of [...times,left??'',price??'']) {expect(text,text).not.toMatch(/[0-9]/);expect(text,text).toMatch(/[٠-٩]/);}
        expect(left).toBe('٠٠:٠٣:٠٠');
        expect(price).toBe('٤٬٣٠٠٫٠٠ USD');
      }
    });
  }
});
