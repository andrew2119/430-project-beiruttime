import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleContext } from '@/shell/locale-context';
import { RecordsList } from './records-view';
import { WatchPassportBlock } from './watch-slot';
import type { SellerRecords } from './records';
import { watchPassports } from './watch-reads';
import { SAMPLE_ISSUER_ID } from '../../../packages/contracts-trust/passports/v1';
import { PassportView } from './view';
import en from './en.json';
import ar from './ar.json';

const listing = (id:string, model:string) => ({id, facts:{brand:'Sample', model, reference:'REF-1'}}) as unknown as SellerRecords['listings'][number];
const passport = {watch_id:'one', passport_id:'00000000-0000-0000-0000-000000000009', inspected_at:'2026-11-17T12:00:00Z', sample:true};
const list = (locale:'en'|'ar', records:SellerRecords) => renderToStaticMarkup(<LocaleContext.Provider value={locale}><RecordsList records={records} locale={locale} organization={null} retry={()=>{}}/></LocaleContext.Provider>);

describe('seller watch passports', () => {
  it.each(['en','ar'] as const)('marks the one sample and says plainly that the other watch has none (%s)', locale => {
    const copy = locale === 'ar' ? ar : en;
    const html = list(locale, {listings:[listing('one','First'),listing('two','Second')], next:null, passports:[passport]});
    // The chip also names itself in a title attribute, so count the visible label.
    expect(html.split(`>${copy.sample}</span>`).length - 1).toBe(1);
    expect(html.split(copy.noPassport).length - 1).toBe(1);
    expect(html).toContain(`/${locale}/passports/${passport.passport_id}`);
  });
  it('never calls a watch passport-less when the status could not be read', () => {
    const html = list('en', {listings:[listing('one','First')], next:null, passports:null});
    expect(html).toContain(en.statusUnknown);
    expect(html).not.toContain(en.noPassport);
  });
  it('shows an honest empty state with the way to create a listing', () => {
    const html = list('en', {listings:[], next:null, passports:[]});
    expect(html).toContain(en.noListings);
    expect(html).toContain('/en/seller/listings');
  });
  it('keeps the watch page block silent while reading, and honest afterwards', () => {
    const block = (value:Parameters<typeof WatchPassportBlock>[0]['passport'], failed=false) => renderToStaticMarkup(<WatchPassportBlock passport={value} failed={failed} locale="en" retry={()=>{}}/>);
    expect(block(undefined)).toBe('');
    expect(block(null)).toContain(en.noPassport);
    expect(block(undefined, true)).toContain(en.statusUnknown);
    expect(block(passport)).toContain(en.sample);
    expect(block({...passport, sample:false})).not.toContain(en.sample);
  });
  it('asks once for a page of watches, and not at all for an empty page', async () => {
    const asked:string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (input:RequestInfo|URL) => { asked.push(String(input)); return new Response('{"items":[]}', {status:200, headers:{'content-type':'application/json'}}); }));
    try {
      expect(await watchPassports([])).toEqual([]);
      await watchPassports(Array.from({length:50}, (_, index) => `watch-${index}`));
    } finally { vi.unstubAllGlobals(); }
    expect(asked.map(url => url.split('ids=')[1].split(',').length)).toEqual([50]);
  });
  it('marks a sample on the passport itself from its signed issuer', () => {
    const html = renderToStaticMarkup(<PassportView retry={()=>{}} answer={{state:'verified',document:{key_id:'key',signature:'x',summary:{schema_version:'passports.summary.v1',passport_id:'passport',issuer_id:SAMPLE_ISSUER_ID,inspected_at:passport.inspected_at,issued_at:passport.inspected_at,scope:'independent_private_sale_inspection',watch_reference:'reference',inspected_revision:1,claim:'historical_inspection_summary_only'}}}}/>);
    expect(html).toContain(en.sample);
    expect(html).toContain(en.sampleNote);
  });
});
