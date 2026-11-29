import {describe,expect,it} from 'vitest';
import type {Order} from '@contracts/contracts-orders/allocation';
import {formatBeirutDateTime,formatNumber,formatTimeLeft} from '../../../packages/ui/src/foundation/numbers';
import {arrivalTime,canonicalReference,copy,deadlineText,ownReservation,supportHref} from './copy';
import {connectedCopy,fill} from './connected-copy';
import {formatDollarText,formatMinor} from './money';
import en from './en.json';
import ar from './ar.json';

const minute=60_000,hour=60*minute;
const at=Date.parse('2026-11-28T02:50:00Z');
const order=(patch:Partial<Order>={}):Order=>({id:'0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01',watch_id:'w-1',listing_id:'l-1',quote_id:'q-1',buyer_id:'buyer',seller_id:'seller',organization_id:null,state:'awaiting_payment',revision:2,currency:'USD',total_minor:22660,deadline:'2026-11-30T02:50:00Z',notified_at:'2026-11-28T02:50:00Z',payment_authority:false,...patch});

describe('the shared Beirut date and time',()=>{
 it('reads the same way on every page, in both languages',()=>{
  expect(formatBeirutDateTime('2026-11-30T02:50:00Z','en','Beirut')).toBe('Mon 30 Nov, 4:50 AM (Beirut)');
  expect(formatBeirutDateTime('2026-11-30T02:50:00Z','ar','بيروت')).toBe('الاثنين ٣٠ نوفمبر، ٤:٥٠ ص (بيروت)');
 });
 it('can leave out the weekday and the zone word',()=>{
  expect(formatBeirutDateTime('2026-11-30T02:50:00Z','en','',undefined,{weekday:false})).toBe('30 Nov, 4:50 AM');
 });
 it('shows the missing label for an empty or unreadable time',()=>{
  expect(formatBeirutDateTime(null,'en','Beirut')).toBe(formatNumber(null,'en'));
  expect(formatBeirutDateTime('not a time','en','Beirut','Not set')).toBe('Not set');
 });
});

describe('time left to pay',()=>{
 it('rounds down so it never promises more time than is left',()=>{
  expect(formatTimeLeft(at+51*hour,at,'en')).toBe('2 days');
  expect(formatTimeLeft(at+47*hour+59*minute,at,'en')).toBe('47 hours');
  expect(formatTimeLeft(at+30*minute+59_000,at,'en')).toBe('30 minutes');
 });
 it('reads one minute through the last minute instead of zero',()=>{
  expect(formatTimeLeft(at+20_000,at,'en')).toBe('1 minute');
  expect(formatTimeLeft(at+59_000,at,'en')).toBe('1 minute');
 });
 it('uses Arabic digits in Arabic',()=>{
  expect(formatTimeLeft(at+5*hour,at,'ar')).toBe('٥ ساعات');
 });
 it('is empty once the deadline has passed',()=>{
  expect(formatTimeLeft(at,at,'en')).toBeNull();
  expect(formatTimeLeft(at-minute,at,'en')).toBeNull();
 });
});

describe('amounts',()=>{
 it('keeps every amount in one shape from exact minor units',()=>{
  expect(formatMinor(22660,'USD','en')).toBe('226.60 USD');
  expect(formatMinor(123456700,'USD','en')).toBe('1,234,567.00 USD');
  expect(formatMinor(22660,'USD','ar')).toBe('٢٢٦٫٦٠ دولار أمريكي');
  expect(formatMinor(Number.MAX_SAFE_INTEGER,'USD','en')).toBe('90,071,992,547,409.91 USD');
 });
 it('reads a dollar amount sent as text in the same shape, exactly',()=>{
  expect(formatDollarText('0.29','en')).toBe('0.29 USD');
  expect(formatDollarText('1234567.89','en')).toBe('1,234,567.89 USD');
  expect(formatDollarText('220.00','ar')).toBe('٢٢٠٫٠٠ دولار أمريكي');
 });
 it('shows no figure for a dollar amount it cannot read exactly',()=>{
  expect(formatDollarText('abc','en')).toBeNull();
  expect(formatDollarText('1.234','en')).toBeNull();
  expect(formatDollarText('-5.00','en')).toBeNull();
  expect(formatDollarText(undefined,'en')).toBeNull();
 });
 it('never shows a broken or negative amount',()=>{
  expect(formatMinor(null,'USD','en')).toBe(formatNumber(null,'en'));
  expect(formatMinor(-1,'USD','en')).toBe(formatNumber(null,'en'));
  expect(formatMinor(1.5,'USD','en','Not known')).toBe('Not known');
 });
});

describe('the payment deadline sentence',()=>{
 const t=copy('en');
 it('names the chosen method deadline with the time left',()=>{
  expect(deadlineText(order(),'2026-11-29T02:50:00Z',at,'en',t)).toBe('Pay by Sun 29 Nov, 4:50 AM (Beirut) - 24 hours left');
 });
 it('falls back to the reservation deadline when the method has none',()=>{
  expect(deadlineText(order(),null,at,'en',t)).toBe('Pay by Mon 30 Nov, 4:50 AM (Beirut) - 2 days left');
 });
 it('says when the time to pay ended',()=>{
  expect(deadlineText(order({state:'expired_fenced'}),null,Date.parse('2026-12-01T00:00:00Z'),'en',t)).toBe('The time to pay ended on Mon 30 Nov, 4:50 AM (Beirut).');
 });
 it('gives the extension to finish a started payment',()=>{
  expect(deadlineText(order({initiation_extended_until:'2026-11-28T04:50:00Z'}),null,at,'en',t)).toBe('Finish paying by Sat 28 Nov, 6:50 AM (Beirut) - 2 hours left');
 });
 it('waits for the payment notice before a clock starts',()=>{
  expect(deadlineText(order({state:'awaiting_notification',deadline:null,notified_at:null}),null,at,'en',t)).toBe(t.notificationPending);
 });
 it('shows no deadline once paid',()=>{
  expect(deadlineText(order({state:'paid_held'}),null,at,'en',t)).toBeNull();
 });
 it('reads in Arabic with Arabic digits',()=>{
  expect(deadlineText(order(),null,at,'ar',copy('ar'))).toBe('ادفع بحلول الاثنين ٣٠ نوفمبر، ٤:٥٠ ص (بيروت) - يتبقى يومان');
 });
});

describe('the buyer\'s own reservation',()=>{
 const mine=order(),released=order({id:'r',state:'expired_released'}),theirs=order({id:'t',buyer_id:'someone else'});
 it('is found by the listing or the watch',()=>{
  expect(ownReservation([theirs,mine],'buyer','l-1',undefined)).toBe(mine);
  expect(ownReservation([theirs,mine],'buyer',undefined,'w-1')).toBe(mine);
 });
 it('ignores reservations that ended and those of other buyers',()=>{
  expect(ownReservation([released,theirs],'buyer','l-1','w-1')).toBeNull();
  expect(ownReservation([mine],undefined,'l-1','w-1')).toBeNull();
  expect(ownReservation(undefined,'buyer','l-1','w-1')).toBeNull();
 });
});

describe('support and references',()=>{
 it('opens Help with the reference already filled in',()=>{
  expect(supportHref('en','0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01')).toBe('/en/help?reference=0e7c3f5a-6b1d-4c8e-9a2f-1d3b5c7e9f01#help-support');
  expect(supportHref('ar',' ')).toBe('/ar/help#help-support');
  expect(supportHref('en')).toBe('/en/help#help-support');
 });
 it('reads a typed reference the same way whatever digits it uses',()=>{
  expect(canonicalReference(' ٠E7C3F5A ')).toBe('0e7c3f5a');
 });
});

describe('a typed arrival time',()=>{
 it('is read as UTC, whatever digits it uses',()=>{
  expect(arrivalTime('2026-11-30T04:50')?.toISOString()).toBe('2026-11-30T04:50:00.000Z');
  expect(arrivalTime(' ٢٠٢٦-١١-٣٠ ٠٤:٥٠:٣٠ ')?.toISOString()).toBe('2026-11-30T04:50:30.000Z');
  expect(arrivalTime('2028-02-29T10:00')?.toISOString()).toBe('2028-02-29T10:00:00.000Z');
 });
 it('refuses a day or an hour that does not exist instead of moving it',()=>{
  for(const typed of ['2026-02-30T10:00','2026-02-29T10:00','2026-11-31T10:00','2026-11-30T24:00','2026-13-01T10:00','30/11/2026','']){
   expect(arrivalTime(typed),typed).toBeNull();
  }
  expect(arrivalTime(null)).toBeNull();
 });
});

describe('wording',()=>{
 it('fills each named value and leaves an unknown name visible',()=>{
  expect(fill('{watch} is reserved for you. Pay by {time}.',{watch:'Seiko 5',time:'Mon 30 Nov, 4:50 AM (Beirut)'})).toBe('Seiko 5 is reserved for you. Pay by Mon 30 Nov, 4:50 AM (Beirut).');
  expect(fill('Pay by {time}',{})).toBe('Pay by {time}');
 });
 it('carries the same keys in English and Arabic',()=>{
  expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
  expect(Object.keys(connectedCopy.ar).sort()).toEqual(Object.keys(connectedCopy.en).sort());
 });
 it('uses no engineering words on the checkout and order pages',()=>{
  const shown=[...Object.values(connectedCopy.en),en.pageTitle,en.payBy,en.finishBy,en.payEnded,en.notificationPending,en.history,en.details,en.uncertain,en.stale];
  expect(shown.filter(text=>/operation|reconcil|revision|idempoten|commission|allocation|attempt/i.test(text))).toEqual([]);
 });
 it('states the quote terms in plain words',()=>{
  expect(fill(connectedCopy.en.terms,{amount:'226.60 USD'})).toBe('I accept this total of 226.60 USD. Fees are not refundable.');
  expect(connectedCopy.en.validUntil).toBe('This quote is valid until {time}.');
  expect(connectedCopy.en.reserved).toBe('{watch} is reserved for you. Pay by {time}.');
 });
});
