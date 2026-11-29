import { describe, expect, it } from 'vitest';
import { auctionLine, beirutTime, defaults, dollarsToMinor, requestSearch, exactMoney, readSearch, rejectedFilters, searchRangeError, sellerLine, updateSearch, withoutRefused, writeSearch } from './url-state';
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
  const open={state:'available',snapshot:{status:'open',current_price:{amount:'1250.00',currency:'USD'},starts_at:'2026-11-29T08:00:00Z',ends_at:'2026-11-30T09:37:00Z'}};
  it('shows the live bid and the time left to the minute',()=>{
    expect(auctionLine(open,now,'en',en)).toBe('Live auction · current bid 1,250.00 USD · ends in 1 h 37 min');
    expect(auctionLine({...open,snapshot:{...open.snapshot,ends_at:'2026-11-30T08:12:00Z'}},now,'en',en)).toBe('Live auction · current bid 1,250.00 USD · ends in 12 min');
    expect(auctionLine({...open,snapshot:{...open.snapshot,ends_at:'2026-12-02T12:00:00Z'}},now,'en',en)).toBe('Live auction · current bid 1,250.00 USD · ends in 2 d 4 h');
  });
  it('says ending now rather than counting below zero',()=>{
    expect(auctionLine({...open,snapshot:{...open.snapshot,ends_at:'2026-11-30T07:59:00Z'}},now,'en',en)).toBe('Live auction · current bid 1,250.00 USD · ending now');
  });
  it('names the start, the end or the missing auction on the Beirut clock',()=>{
    expect(auctionLine({...open,snapshot:{...open.snapshot,status:'scheduled',starts_at:'2026-12-01T10:00:00Z'}},now,'en',en)).toBe(`Auction starts ${beirutTime('2026-12-01T10:00:00Z','en')} (Beirut)`);
    expect(auctionLine({...open,snapshot:{...open.snapshot,status:'ended'}},now,'en',en)).toBe(`Ended on ${beirutTime('2026-11-30T09:37:00Z','en')} (Beirut)`);
    expect(auctionLine({state:'not_started',snapshot:null},now,'en',en)).toBe('Auction not open yet');
    expect(beirutTime('2026-12-01T10:00:00Z','en')).toMatch(/12:00/);
  });
  it('reads in Arabic with Arabic digits',()=>{
    expect(auctionLine(open,now,'ar',ar)).toContain('١ س ٣٧ د');
  });
  it('names a business seller and leaves a private seller unnamed',()=>{
    expect(sellerLine({kind:'dealer',display_name:'Hamra Time House'},en)).toBe('Dealer · Hamra Time House');
    expect(sellerLine({kind:'brand',display_name:'Atelier Nord'},en)).toBe('Sold by the brand · Atelier Nord');
    expect(sellerLine({kind:'private',display_name:'Rami K.'},en)).toBe('Private seller');
  });
});
