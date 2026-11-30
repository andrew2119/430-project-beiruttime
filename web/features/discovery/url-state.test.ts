import { describe, expect, it } from 'vitest';
import type { AuctionRead, AuctionSnapshot } from '@contracts/contracts-catalog/discovery';
import { assuranceLine, auctionLine, boundedValue, cleanedSearch, defaults, dollarsToMinor, requestSearch, exactMoney, readSearch, rejectedFilters, searchRangeError, sellerLine, updateSearch, withoutRefused, writeSearch } from './url-state';
import en from './en.json';
import ar from './ar.json';
import { publicImageURL } from './photo';
describe('public URL and exact currency contract',()=>{
  it('round trips known Arabic filters and drops unknown parameters',()=>{
    const state={...defaults,q:'رولكس ٣٦',brand:'Rolex',sort:'price_asc',cursor:'position'};
    expect(readSearch(new URLSearchParams(writeSearch(state)))).toEqual(state);
    expect(writeSearch(readSearch(new URLSearchParams('secret=x&q=watch')))).toBe('q=watch');
    expect(updateSearch(state,{brand:'Omega'}).cursor).toBe('');
  });
  it('validates ranges before requesting market data',()=>{
    expect(searchRangeError({...defaults,min_price:'١٠٠',max_price:'٩٩'})).toBe(true);
    expect(searchRangeError({...defaults,min_price:'۱۰۰',max_price:'۱۰۰'})).toBe(false);
    for(const value of ['NaN','Infinity','1.555','-1','1e2','9000000000000001']) expect(searchRangeError({...defaults,min_price:value})).toBe(true);
  });
  it('converts typed dollars exactly and preserves legacy cents links',()=>{
    expect(dollarsToMinor('١٢٥٠٫٥٠')).toBe('125050');
    expect(dollarsToMinor('90000000000000.00')).toBe('9000000000000000');
    expect(dollarsToMinor('90000000000000.01')).toBeNull();
    expect(dollarsToMinor('1e3')).toBeNull();
    const state=readSearch(new URLSearchParams('min_minor=125050'));
    expect(state.min_price).toBe('1250.50');
    expect(requestSearch(state)).toBe('min_minor=125050');
    expect(requestSearch({...defaults,min_price:'0.01',max_price:'5000'})).toBe('min_minor=1&max_minor=500000');
    expect(()=>requestSearch({...defaults,currency:'LBP'})).toThrow();
  });
  it('does not round money through a floating point number',()=>{
    expect(exactMoney('90000000000000.01','USD','en')).toBe('90,000,000,000,000.01 USD');
    expect(exactMoney('4300','USD','en')).toBe('4,300.00 USD');
    expect(exactMoney('NaN','USD','en')).toBe('—');
  });
  it('permits only public media references',()=>{
    expect(publicImageURL('/demo/watches/one.jpg')).toBe('/demo/watches/one.jpg');
    expect(publicImageURL('/api/web/v1/catalog/v1/listings/watch/photos/photo/hero')).toBe('/api/web/v1/catalog/v1/listings/watch/photos/photo/hero');
    for(const value of ['//external/photo','https://external/photo','/api/private/evidence','/demo/watches/../secret','/demo/watches/x?token=secret','/api/web/v1/catalog/v1/media/unscoped'])expect(publicImageURL(value)).toBeNull();
  });
});
describe('a filter the list cannot use',()=>{
  it('names a linked sale type or sort the list does not know, and searches without it',()=>{
    const params=new URLSearchParams('sale_mode=offers&sort=cheapest&brand=Omega');
    expect(rejectedFilters(params)).toEqual(['sale_mode','sort']);
    expect(readSearch(params)).toEqual({...defaults,brand:'Omega'});
    expect(rejectedFilters(new URLSearchParams('sale_mode=offer&sort=price_asc'))).toEqual([]);
  });
  it('drops only the search words when there are more than the server takes',()=>{
    const eight='Rolex Submariner Date 41 black dial steel bracelet';
    const kept=new URLSearchParams({q:` ${eight} `,brand:'Rolex'});
    expect(rejectedFilters(kept)).toEqual([]);
    const nine=new URLSearchParams({q:`${eight} 2021`,brand:'Rolex'});
    expect(rejectedFilters(nine)).toEqual(['q']);
    expect(cleanedSearch(nine,readSearch(nine),null)).toBe('brand=Rolex');
  });
  it('holds typed search words to the first eight and leaves other fields their words',()=>{
    const eight='Rolex Submariner Date 41 black dial steel bracelet';
    expect(boundedValue('q',`${eight} 2021 box`)).toBe(`${eight} `);
    expect(boundedValue('q',`${eight} 2`)).toBe(`${eight} `);
    expect(boundedValue('q',`${eight} `)).toBe(`${eight} `);
    expect(boundedValue('model',`${eight} 2021 box`)).toBe(`${eight} 2021 box`);
    expect(boundedValue('brand','a'.repeat(101))).toBe('a'.repeat(100));
  });
  it('refuses an over-long filter instead of cutting it, and drops a bad page position quietly',()=>{
    const long=new URLSearchParams({brand:'a'.repeat(101),model:'Reference'});
    expect(rejectedFilters(long)).toEqual(['brand']);
    expect(readSearch(long)).toEqual({...defaults,model:'Reference'});
    const position=new URLSearchParams({cursor:'c'.repeat(1025),brand:'Omega'});
    expect(rejectedFilters(position)).toEqual([]);
    expect(readSearch(position)).toEqual({...defaults,brand:'Omega'});
  });
  it('moves to the search without the refused filter, from the first page',()=>{
    const linked=new URLSearchParams('sale_mode=offers&brand=Omega&cursor=next');
    expect(cleanedSearch(linked,readSearch(linked),null)).toBe('brand=Omega');
    const state={...defaults,brand:'Omega',location:'Beirut'},none=new URLSearchParams();
    for(const code of ['validation_error','invalid_filters'])expect(cleanedSearch(none,state,{code,details:{fields:[{path:'query.brand'}]}})).toBe('location=Beirut');
  });
  it('drops nothing for another refusal, or when there is nothing left to drop',()=>{
    const none=new URLSearchParams(),state={...defaults,brand:'Omega'};
    for(const code of ['invalid_cursor','invalid_range','unavailable'])expect(cleanedSearch(none,state,{code,details:{}})).toBeNull();
    expect(cleanedSearch(none,defaults,{code:'validation_error',details:{}})).toBeNull();
    expect(cleanedSearch(none,state,null)).toBeNull();
  });
  it('keeps the rest of the search when the server names the refused filter',()=>{
    const state={...defaults,brand:'Omega',min_price:'100',cursor:'next'};
    expect(withoutRefused(state,{fields:[{path:'query.min_minor'}]})).toEqual({...defaults,brand:'Omega'});
    expect(withoutRefused(state,{fields:[{path:'query.brand'}]})).toEqual({...defaults,min_price:'100'});
  });
  it('starts over when the server names nothing it can point to',()=>{
    expect(withoutRefused({...defaults,brand:'Omega'},{})).toEqual(defaults);
    expect(withoutRefused({...defaults,brand:'Omega'},{fields:[{path:'body.other'}]})).toEqual(defaults);
  });
});
describe('the lines a watch card reads',()=>{
  const now=Date.parse('2026-11-30T08:00:00Z');
  const snapshot:AuctionSnapshot={auction_id:'auction',listing_id:'watch',revision:2,last_sequence:1,current_price:{amount:'1250.00',currency:'USD'},opening_price:{amount:'900.00',currency:'USD'},server_time:'2026-11-30T08:00:00Z',starts_at:'2026-11-29T08:00:00Z',ends_at:'2026-11-30T09:37:00Z',end_version:1,status:'open',bids:[],history_truncated:false};
  const read=(patch:Partial<AuctionSnapshot>={}):AuctionRead=>({state:'available',snapshot:{...snapshot,...patch}});
  const unbid={current_price:{amount:'0.00',currency:'USD' as const}};
  it('shows the live bid and the time left to the minute',()=>{
    expect(auctionLine(read(),now,'en',en)).toBe('Live auction · current bid 1,250.00 USD · ends in 1 h 37 min');
    expect(auctionLine(read({ends_at:'2026-11-30T08:12:00Z'}),now,'en',en)).toBe('Live auction · current bid 1,250.00 USD · ends in 12 min');
    expect(auctionLine(read({ends_at:'2026-12-02T12:00:00Z'}),now,'en',en)).toBe('Live auction · current bid 1,250.00 USD · ends in 2 d 4 h');
  });
  it('shows the opening price, named as such, before the first public bid',()=>{
    expect(auctionLine(read(unbid),now,'en',en)).toBe('Live auction · opening bid 900.00 USD · ends in 1 h 37 min');
    expect(auctionLine(read({...unbid,ends_at:'2026-11-30T07:59:00Z'}),now,'en',en)).toBe('Live auction · opening bid 900.00 USD · ending now');
  });
  it('says ending now rather than counting below zero',()=>{
    expect(auctionLine(read({ends_at:'2026-11-30T07:59:00Z'}),now,'en',en)).toBe('Live auction · current bid 1,250.00 USD · ending now');
  });
  it('names the start and the end on the Beirut clock',()=>{
    // Beirut is two hours ahead of UTC at the end of November.
    const starts=auctionLine(read({status:'scheduled',starts_at:'2026-12-01T10:00:00Z'}),now,'en',en);
    expect(starts).toMatch(/^Auction starts (?=.*Dec)(?=.*\b1\b)(?=.*2026)(?=.*12:00).* \(Beirut\)$/);
    expect(auctionLine(read({status:'ended'}),now,'en',en)).toMatch(/^Ended on (?=.*Nov)(?=.*\b30\b)(?=.*2026)(?=.*11:37).* \(Beirut\)$/);
  });
  it('tells an auction that has not opened from one it cannot read',()=>{
    expect(auctionLine({state:'not_started',snapshot:null},now,'en',en)).toBe('Auction not open yet');
    expect(auctionLine({state:'unavailable',snapshot:null},now,'en',en)).toBe('Auction details are unavailable right now');
  });
  it('reads in Arabic with Arabic digits',()=>{
    expect(auctionLine(read(),now,'ar',ar)).toContain('١ س ٣٧ د');
  });
  it('names a business seller and leaves a private seller unnamed',()=>{
    expect(sellerLine({kind:'dealer',display_name:'Hamra Time House'},en)).toBe('Dealer · Hamra Time House');
    expect(sellerLine({kind:'brand',display_name:'Atelier Nord'},en)).toBe('Sold by the brand · Atelier Nord');
    expect(sellerLine({kind:'private',display_name:'Rami K.'},en)).toBe('Private seller');
  });
});
describe('a private watch with no recorded inspection',()=>{
  it('says no result is recorded yet, in both languages, and never borrows the business wording',()=>{
    const none={kind:'private_inspection' as const,status:'unavailable'};
    expect(assuranceLine(none,en)).toBe('No inspection result recorded yet');
    expect(assuranceLine(none,ar)).toBe(ar.inspectionNone);
    expect(assuranceLine({kind:'private_inspection',status:'passed'},en)).toBe(en.passed);
    expect(assuranceLine({kind:'official_business',status:'unavailable'},en)).toBe(en.assuranceUnavailable);
  });
});
