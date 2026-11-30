import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { PolicyFacts, SellerActions, outcomeCopy, reasonFits, sellerChoices } from './panel';
import type { PolicySnapshot, SellerPolicySnapshot } from '@contracts/contracts-auction/policy';
import en from './en.json';
import ar from './ar.json';
vi.mock('@/features/identity/session',()=>({useSession:()=>null,authenticatedRequest:vi.fn()}));
const policy:PolicySnapshot={policy_version:'fixed-end.v2',auction_id:'auction',revision:2,end_version:3,current_ends_at:'2026-11-16T15:00:00Z',server_time:'2026-11-16T14:59:00Z',frozen:true,reserve_set:true,mode:'prebid_pending',schedule_state:'ended_legacy_review'};
it.each(['en','ar'] as const)('renders %s fixed end without reserve comparison or removed controls',locale=>{
 const t=locale==='ar'?ar:en;
 const html=renderToStaticMarkup(createElement(PolicyFacts,{locale,policy}));
 // The page says once that the end is fixed; no card repeats it.
 expect(html).not.toContain(t.boundary);expect(html).toContain(t.endedReview);
 expect(html).not.toContain(t.reserveNotMet);expect(html).not.toContain('<input');expect(html).not.toContain('<select');
});
it.each(['en','ar'] as const)('renders the seller-only reserve comparison in %s',locale=>{
 const html=renderToStaticMarkup(createElement(PolicyFacts,{locale,policy:{...policy,reserve_met:false,cancellation_eligible:false}}));
 expect(html).toContain((locale==='ar'?ar:en).reserveNotMet);
});
it.each(['en','ar'] as const)('compares no reserve in %s before anyone has bid',locale=>{
 const t=locale==='ar'?ar:en;
 const html=(changes:Partial<SellerPolicySnapshot>)=>renderToStaticMarkup(createElement(PolicyFacts,{locale,policy:{...policy,mode:'bidding',schedule_state:'live',frozen:false,reserve_met:false,cancellation_eligible:true,...changes} as SellerPolicySnapshot}));
 // An open auction nobody has bid on, and a finished one the service reports as having no bid.
 for(const quiet of [html({}),html({frozen:true,mode:'closed_no_sale',schedule_state:'ended',bid_placed:false})]){
  expect(quiet).toContain(t.reserveNoBid);expect(quiet).not.toContain(t.reserveNotMet);expect(quiet).not.toContain(t.reserveMet);
 }
 const bid=html({frozen:true,bid_placed:true});
 expect(bid).toContain(t.reserveNotMet);expect(bid).not.toContain(t.reserveNoBid);
});
it('keeps dictionary keys equal',()=>expect(Object.keys(en).sort()).toEqual(Object.keys(ar).sort()));
it.each(['en','ar'] as const)('heads each auction with the watch name and a formatted Beirut end time in %s',locale=>{
 const t=locale==='ar'?ar:en;
 const html=renderToStaticMarkup(createElement(PolicyFacts,{locale,policy:{...policy,mode:'closed_no_sale',schedule_state:'scheduled'} as PolicySnapshot,heading:'Omega Seamaster'}));
 expect(html).toContain('<h2 class="bt-card-title">Omega Seamaster');expect(html).not.toContain(t.title);
 const ends=locale==='ar'?'١٦ تشرين الثاني ٢٠٢٦، ٥:٠٠ م بتوقيت بيروت':'16 Nov 2026, 5:00 PM Beirut';
 expect(html).toContain(`<time dateTime="2026-11-16T15:00:00Z">${ends}</time>`);
 expect(html).not.toContain('>2026-11-16T15:00:00Z<');expect(html).toContain(t.held);expect(html).toContain(t.frozen);
});
const seller=(changes:Partial<SellerPolicySnapshot>={}):SellerPolicySnapshot=>({...policy,frozen:false,mode:'bidding',schedule_state:'live',reserve_met:false,cancellation_eligible:true,...changes});
const actions=(value:SellerPolicySnapshot,locale:'en'|'ar'='en')=>renderToStaticMarkup(createElement(SellerActions,{policy:value,locale,send:vi.fn(),done:vi.fn()}));
it('offers the seller cancel before the start, cancel or end now once live, and nothing once anyone has bid',()=>{
 expect(sellerChoices(seller({schedule_state:'scheduled'}))).toEqual(['cancel']);
 expect(sellerChoices(seller())).toEqual(['cancel','seller_end']);
 expect(sellerChoices(seller({cancellation_eligible:false}))).toEqual([]);
 expect(actions(seller({cancellation_eligible:false}))).toBe('');
});
it.each(['en','ar'] as const)('shows the seller both actions on a live no-bid auction in %s, with no form until one is chosen',locale=>{
 const t=locale==='ar'?ar:en;
 const html=actions(seller(),locale);
 expect(html).toContain(t.cancelAction);expect(html).toContain(t.endAction);
 expect(html).not.toContain('<form');expect(html).not.toContain('<textarea');
 expect(actions(seller({schedule_state:'scheduled'}),locale)).not.toContain(t.endAction);
});
it.each(['en','ar'] as const)('tells the seller a cancel is under way, then done, in %s',locale=>{
 const t=locale==='ar'?ar:en;
 const pending=renderToStaticMarkup(createElement(PolicyFacts,{locale,policy:seller({mode:'cancellation_pending',frozen:true,cancellation_eligible:false})}));
 expect(pending).toContain(t.cancelling);expect(pending).not.toContain(t.held);
 const done=renderToStaticMarkup(createElement(PolicyFacts,{locale,policy:seller({mode:'cancelled',frozen:true,cancellation_eligible:false})}));
 expect(done).toContain(t.cancelled);expect(done).not.toContain(t.held);
});
it.each(['en','ar'] as const)('never tells the seller a cancelled auction watch is for sale, and points to a new listing in %s',locale=>{
 const t=locale==='ar'?ar:en;
 const newListing=locale==='ar'?'أنشئ إعلانًا جديدًا':'make a new listing';
 const forSale=locale==='ar'?/متاحة للبيع/:/free|for sale/i;
 for(const line of [t.cancelExplain,t.cancelled,outcomeCopy('cancelled',t)])expect(line).toContain(newListing);
 for(const line of [t.cancelExplain,t.cancelling,t.cancelled,outcomeCopy('cancellation_pending',t),outcomeCopy('cancelled',t)])expect(line).not.toMatch(forSale);
});
it('counts the reason by character after trimming, as the server does',()=>{
 expect(reasonFits('  too short ')).toBe(false);
 expect(reasonFits('No longer for sale')).toBe(true);
 expect(reasonFits('\u231A'.repeat(9))).toBe(false);
 expect(reasonFits('\u{1F570}'.repeat(10))).toBe(true);
 expect(reasonFits('x'.repeat(2000))).toBe(true);expect(reasonFits('x'.repeat(2001))).toBe(false);
});
it.each(['en','ar'] as const)('gives every server answer its own plain words in %s',locale=>{
 const t=locale==='ar'?ar:en;
 for(const code of ['seller_ended','cancellation_pending','cancelled','bids_present','cancellation_denied','seller_end_denied','stale_revision','auction_ended','auction_final','follow_up_unavailable','reason_required','revision_required','idempotency_conflict','legacy_reconciliation','forbidden','not_found'])
  expect(outcomeCopy(code,t)).not.toBe(t.outcome_unavailable);
 expect(outcomeCopy('something_new',t)).toBe(t.outcome_unavailable);
});
