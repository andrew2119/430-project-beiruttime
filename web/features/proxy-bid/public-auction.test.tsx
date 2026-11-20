import {expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import type {AuctionSnapshot} from '@contracts/contracts-auction/core';
import {BuyerAuctionView,PublicAuctionFacts} from './proxy-bid';
const source=vi.hoisted(()=>({current:{} as Record<string,unknown>}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>source.current}));
const auction={id:'auction-test',revision:3,status:'live',current_minor:430000,next_minimum_minor:440000,starts_at:'2030-01-01T00:00:00Z',ends_at:'2030-01-02T00:00:00Z',server_time:'2030-01-01T23:59:59Z'} as AuctionSnapshot;
it.each(['en','ar'] as const)('shows public facts and masked accepted history in %s',locale=>{
  source.current={data:{snapshot:auction,items:[{sequence:1,bidder:'bidder-test',amount_minor:430000}],has_more:true,next_sequence:1}};
  const html=renderToStaticMarkup(<PublicAuctionFacts auction={auction} locale={locale}/>);
  expect(html).toContain(locale==='en'?'Next minimum':'الحد الأدنى التالي');
  expect(html).toContain('bidder-test');
  expect(html).toContain(locale==='en'?'More accepted bids':'المزيد من المزايدات المقبولة');
});
it.each([['2030-01-01T23:59:59Z','1 seconds'],['2030-01-02T00:00:00Z','0 seconds'],['2030-01-02T00:00:01Z','0 seconds']])('counts down from authoritative time %s',(server_time,text)=>{
  source.current={isPending:true};
  expect(renderToStaticMarkup(<PublicAuctionFacts auction={{...auction,server_time}} locale="en"/>)).toContain(text);
});
it('shows unavailable history with retry rather than invented empty history',()=>{
  source.current={isError:true,refetch:vi.fn()};
  const html=renderToStaticMarkup(<PublicAuctionFacts auction={auction} locale="en"/>);
  expect(html).toContain('Bid history unavailable');expect(html).not.toContain('No accepted bids');
});
it('renders an actual empty history only from a matching result',()=>{
  source.current={data:{snapshot:auction,items:[],has_more:false,next_sequence:0}};
  expect(renderToStaticMarkup(<PublicAuctionFacts auction={auction} locale="en"/>)).toContain('No accepted bids');
});

vi.mock('./session',()=>({useBuyerSession:()=>({state:'signed-out',signedIn:false,fingerprint:null,roles:[]})}));
it('uses Arabic digits for the server countdown',()=>{
  source.current={isPending:true};
  expect(renderToStaticMarkup(<PublicAuctionFacts auction={auction} locale="ar"/>)).toContain('١ ثانية');
});
it.each(['en','ar'] as const)('explains an empty buyer auction response with recovery in %s',locale=>{
  source.current={data:{items:[]},isSuccess:true,refetch:vi.fn()};
  const html=renderToStaticMarkup(<BuyerAuctionView locale={locale} listingId="listing-test"/>);
  expect(html).toContain(locale==='en'?'Temporarily unavailable':'الخدمة غير متاحة مؤقتاً');
  expect(html).toContain(locale==='en'?'Refresh to check current access':'حدّث للتحقق من الصلاحية');
  expect(html).toContain(locale==='en'?'Try again':'حاول مجدداً');
});
