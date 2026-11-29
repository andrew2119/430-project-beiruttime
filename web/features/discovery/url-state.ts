import { normalizeDigits } from '@beirut-time/i18n';
export const fields = ['q','brand','model','location','min_price','max_price','currency','sale_mode','sort','cursor'] as const;
export type SearchField = typeof fields[number];
export type SearchState = Record<SearchField, string>;
export const defaults: SearchState = { q:'',brand:'',model:'',location:'',min_price:'',max_price:'',currency:'USD',sale_mode:'',sort:'newest',cursor:'' };
export const saleModes = ['','fixed','auction','offer'] as const;
export const sorts = ['newest','ending_soon','price_asc','price_desc'] as const;
// The server's own bounds, so a typed or linked value never reaches it out of range.
const choices: Partial<Record<SearchField, readonly string[]>> = { sale_mode:saleModes, sort:sorts, currency:['USD'] };
const lengths: Record<SearchField, number> = { q:160,brand:100,model:160,location:160,min_price:200,max_price:200,currency:3,sale_mode:16,sort:16,cursor:1024 };
const usable = (field: SearchField, value: string) => !choices[field] || choices[field]!.includes(value);
// One pure URL codec; never copy unknown query parameters into requests.
export function readSearch(params: Pick<URLSearchParams,'get'>): SearchState {
  const state = {...defaults};
  for (const field of fields) {
    const value = params.get(field);
    if (value !== null && usable(field, value)) state[field] = value.slice(0, lengths[field]);
  }
  for (const [legacy, field] of [['min_minor','min_price'],['max_minor','max_price']] as const) {
    const value=params.get(legacy);
    if(value!==null && params.get(field)===null) {
      const digits=normalizeDigits(value).trim();
      state[field]=/^\d{1,16}$/.test(digits)?`${BigInt(digits)/100n}.${String(BigInt(digits)%100n).padStart(2,'0')}`:'invalid';
    }
  }
  return state;
}
/** Known filters whose linked value the collection cannot use; they are left out of the search. */
export function rejectedFilters(params: Pick<URLSearchParams,'get'>): SearchField[] {
  return fields.filter(field => { const value = params.get(field); return value !== null && !usable(field, value); });
}
const serverNames: Record<string, SearchField> = { min_minor:'min_price', max_minor:'max_price' };
/** The search without the filters a refused request named, or without every filter when it named none it knows. */
export function withoutRefused(state: SearchState, details: Record<string, unknown>): SearchState {
  const named = Array.isArray(details.fields) ? details.fields.flatMap(entry => {
    const path = entry && typeof entry === 'object' && typeof (entry as {path?:unknown}).path === 'string' ? (entry as {path:string}).path : '';
    const name = path.startsWith('query.') ? path.slice(6) : '';
    const field = serverNames[name] ?? (fields as readonly string[]).find(known => known === name);
    return field ? [field as SearchField] : [];
  }) : [];
  if (!named.length) return {...defaults};
  const next = {...state, cursor:''};
  for (const field of named) next[field] = defaults[field];
  return next;
}
export function writeSearch(state: SearchState): string {
  const params = new URLSearchParams();
  for (const field of fields) if(state[field] && state[field] !== defaults[field]) params.set(field,state[field]);
  return params.toString();
}
export function dollarsToMinor(value: string): string | null {
  const normalized = normalizeDigits(value).trim().replace('٫','.');
  if (!normalized) return '';
  if (!/^\d{1,14}(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2,'0'));
  return minor <= 9000000000000000n ? String(minor) : null;
}
export function searchRangeError(state: SearchState): boolean {
  const min = dollarsToMinor(state.min_price), max = dollarsToMinor(state.max_price);
  return state.currency !== 'USD' || min === null || max === null || !!(min && max && BigInt(min) > BigInt(max));
}
export function requestSearch(state: SearchState): string {
  if (searchRangeError(state)) throw new RangeError('Invalid dollar range');
  const params = new URLSearchParams(writeSearch(state));
  params.delete('min_price'); params.delete('max_price');
  for (const [field, value] of [['min_minor',state.min_price],['max_minor',state.max_price]]) {
    const minor = dollarsToMinor(value);
    if (minor) params.set(field, minor);
  }
  return params.toString();
}
export function updateSearch(state: SearchState, patch: Partial<SearchState>): SearchState {
  return { ...state, cursor: '', ...patch };
}
export function saleStateLabel(state: string, t: Record<string,string>): string {
  return state==='not_started'?t.awaitingAuction:state==='unavailable'?t.saleUnavailable:t[state];
}
export function exactMoney(amount: string, currency: string, locale: 'en'|'ar'): string {
  if(!/^-?\d+(\.\d{1,4})?$/.test(amount)) return '—';
  const [whole,fraction=''] = amount.split('.');
  const digits = new Intl.NumberFormat(locale === 'ar' ? 'ar-LB' : 'en-US', {maximumFractionDigits:0}).format(BigInt(whole));
  const decimals = fraction.padEnd(2,'0');
  const decimalDigits = locale === 'ar' ? decimals.replace(/\d/g,d=>'٠١٢٣٤٥٦٧٨٩'[Number(d)]) : decimals;
  return `${digits}${decimals ? (locale === 'ar' ? '٫' : '.')+decimalDigits : ''} ${currency}`;
}
/** Fills `{name}` slots in a copy line. */
export function fill(line: string, values: Record<string, string>): string {
  return line.replace(/\{(\w+)\}/g, (slot, name: string) => values[name] ?? slot);
}
/** A date and time on the Beirut clock, in the reader's language. */
export function beirutTime(iso: string, locale: 'en'|'ar'): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat(locale === 'ar' ? 'ar-LB' : 'en-LB', {dateStyle:'medium', timeStyle:'short', timeZone:'Asia/Beirut'}).format(date);
}
/** Time left, to the minute: "1 h 37 min", "2 d 4 h" or "12 min". */
export function timeLeft(ms: number, locale: 'en'|'ar', t: Record<string,string>): string {
  const minutes = Math.max(1, Math.ceil(ms / 60000)), number = new Intl.NumberFormat(locale === 'ar' ? 'ar-LB' : 'en-US');
  const d = Math.floor(minutes / 1440), h = Math.floor(minutes % 1440 / 60), m = minutes % 60;
  if (d) return fill(t.durationDays, {d:number.format(d), h:number.format(h)});
  if (h) return fill(t.durationHours, {h:number.format(h), m:number.format(m)});
  return fill(t.durationMinutes, {m:number.format(m)});
}
type AuctionLineRead = {state:string; snapshot:{status:string; current_price:{amount:string; currency:string}; starts_at?:string|null; ends_at:string}|null};
/** The one line an auction shows on its card and its sale panel, read at `now` on the server's clock. */
export function auctionLine(read: AuctionLineRead, now: number, locale: 'en'|'ar', t: Record<string,string>): string {
  const auction = read.state === 'available' ? read.snapshot : null;
  if (!auction) return t.auctionNotOpen;
  if (auction.status === 'cancelled') return t.auctionCancelled;
  if (auction.status === 'ended') return fill(t.auctionEnded, {date:beirutTime(auction.ends_at, locale)});
  if (auction.status === 'scheduled') return auction.starts_at ? fill(t.auctionStarts, {date:beirutTime(auction.starts_at, locale)}) : t.auctionNotOpen;
  const price = exactMoney(auction.current_price.amount, auction.current_price.currency, locale), left = Date.parse(auction.ends_at) - now;
  return left > 0 ? fill(t.auctionLive, {price, time:timeLeft(left, locale, t)}) : fill(t.auctionClosing, {price});
}
/** The seller as a card names them: a private seller stays unnamed, a business is named with its kind. */
export function sellerLine(seller: {kind:string; display_name:string}, t: Record<string,string>): string {
  if (seller.kind === 'dealer') return fill(t.sellerDealer, {name:seller.display_name});
  if (seller.kind === 'brand') return fill(t.sellerBrand, {name:seller.display_name});
  return t.sellerPrivate;
}
