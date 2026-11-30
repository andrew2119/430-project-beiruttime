import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import type { ReactNode } from 'react';
import { formatMoney } from '@beirut-time/ui/foundation';

const state=vi.hoisted(()=>({locale:'en',items:[] as unknown[],failure:null as null|number,reads:[] as unknown[][]}));
vi.mock('next/navigation',()=>({usePathname:()=>'/en/operations/payouts',useRouter:()=>({push:vi.fn(),replace:vi.fn(),prefetch:vi.fn()}),useSearchParams:()=>new URLSearchParams()}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/features/identity/session',()=>({
  useSession:()=>({access_fingerprint:'current-access',principal:{actor:{subject_id:'money-operator'}}}),
  useSessionState:()=>'authenticated',refreshSession:vi.fn(),authenticatedRequest:vi.fn()
}));
vi.mock('@/lib/page-speed/arrival',()=>({AnswerArrival:({children}:{children:ReactNode})=><div data-page-answer="">{children}</div>}));
vi.mock('@/lib/page-speed/read',async()=>{
  const {ApiError}=await vi.importActual<typeof import('@/lib/api/client')>('@/lib/api/client');
  return {usePageRead:(read:{key:unknown[]})=>{
    state.reads.push([...read.key]);
    const error=state.failure?new ApiError(state.failure,'failed',''):null;
    return {isPending:false,isError:!!error,isFetching:false,error,refetch:vi.fn(),data:error?undefined:{items:state.items}};
  }};
});
import { ApiError } from '@/lib/api/client';
import { authenticatedRequest } from '@/features/identity/session';
import PayoutsView, { PayoutCard } from './view';
import { releasePayout, type Condition, type Payout, type ReleaseResult } from './read';

const NOW=Date.parse('2026-11-30T12:00:00Z');
const snapshot={subject_id:'order-0001',watch_id:'watch-1',revision:4,organization_id:'shop-org',currency:'USD',principal_minor:250000,
  business_fee_minor:12500,quote_id:'quote-1',quote_revision:2,policy_revision:3,recipient_id:'account-1',recipient_revision:1};
const payout=(missing:Condition[]=[],closes_at:string|null='2026-11-29T12:00:00Z'):Payout=>({
  order_id:'order-0001',shop_name:'Hamra Watch House',state:'ready',preview:{snapshot,missing,closes_at}});
const render=()=>renderToStaticMarkup(<PayoutsView/>);
const card=(item:Payout,outcome:ReleaseResult|null=null,problem:'notAssigned'|'unconfirmed'|null=null)=>
  renderToStaticMarkup(<PayoutCard item={item} outcome={outcome} problem={problem} running={false} now={NOW} onRelease={()=>undefined}/>);
beforeEach(()=>{state.locale='en';state.items=[payout()];state.failure=null;state.reads=[];vi.clearAllMocks();});

it('reads the operator’s payouts and shows each preview in both languages',()=>{
  const english=render();
  for(const text of ['Hamra Watch House','order-0001','Sale amount','Pays the shop','Buyer’s window','Ready to release','Release payout','data-page-answer'])expect(english).toContain(text);
  expect(english).toContain(formatMoney(250000,'USD','en'));
  expect(english).toContain(formatMoney(237500,'USD','en'));
  expect(state.reads).toEqual([['shop-payouts.v1','current-access']]);
  state.locale='ar';
  const arabic=render();
  for(const text of ['الدفعات','Hamra Watch House','order-0001','مبلغ البيع','المستحق للمتجر','جاهزة للتحويل','تحويل الدفعة'])expect(arabic).toContain(text);
});

it('says whether the buyer’s window is open, closed or not started',()=>{
  expect(card(payout([],'2026-11-29T12:00:00Z'))).toContain('Closed ');
  const open=card(payout(['window_open'],'2026-12-03T12:00:00Z'));
  expect(open).toContain('Open until ');
  expect(open).toContain('The buyer’s 7-day window is still open.');
  expect(open).not.toContain('Release payout');
  expect(card(payout(['receipt_required'],null))).toContain('Not started');
});

it('shows an empty list in plain words',()=>{
  state.items=[];
  expect(render()).toContain('No shop payouts for you');
  state.locale='ar';
  expect(render()).toContain('لا دفعات متاجر لك');
});

it('says when one sale could not be read instead of hiding it',()=>{
  state.items=[{order_id:'order-0002',shop_name:null,state:'unavailable',preview:null}];
  const html=render();
  for(const text of ['Shop name unavailable','order-0002','Not read','could not be read right now'])expect(html).toContain(text);
  expect(html).not.toContain('Release payout');
});

it('separates refused access from an outage and renders no payout for either',()=>{
  for(const [status,title] of [[403,'Access denied'],[503,'Payouts unavailable']] as const) {
    state.failure=status;
    const html=render();
    expect(html).toContain(title);
    expect(html).toContain('role="alert"');
    expect(html).not.toContain('Hamra Watch House');
  }
});

it('allows a release bound to exactly the preview shown, and says what was paid',async()=>{
  vi.mocked(authenticatedRequest).mockResolvedValueOnce({state:'paid_out',missing:[],net_minor:237500});
  const item=payout();
  const result=await releasePayout('current-access',item.preview!,'money-operator','operation-1');
  const [path,init]=vi.mocked(authenticatedRequest).mock.calls[0]!;
  expect(path).toBe('/api/web/v1/orders/v1/releases');
  expect(init).toMatchObject({method:'POST',accessFingerprint:'current-access',headers:{'Idempotency-Key':'operation-1'}});
  expect(JSON.parse(String(init!.body))).toEqual({schema_version:'orders.releases.v1',operation_id:'operation-1',actor_id:'money-operator',
    expected_revision:4,organization_id:'shop-org',subject_id:'order-0001',watch_id:'watch-1',quote_id:'quote-1',quote_revision:2,
    policy_revision:3,recipient_id:'account-1',recipient_revision:1});
  const html=card(item,result);
  expect(html).toContain(`Released ${formatMoney(237500,'USD','en')} to the shop’s payout account`);
  expect(html).toContain('>Released<');
  expect(html).not.toContain('Release payout');
});

it('says a pending release is recorded and waiting',()=>{
  expect(card(payout(),{state:'pending',missing:[],net_minor:null})).toContain('waiting for the transfer to finish');
});

it.each([
  ['window_open','The buyer’s 7-day window is still open.'],
  ['recipient_unverified','The shop has no payout account saved yet.'],
  ['hold_active','A dispute, return or cancellation is open on this sale.'],
] as const)('refuses a release when %s and says why',(reason,text)=>{
  const html=card(payout(),{state:'denied',missing:[reason],net_minor:null});
  expect(html).toContain('Not released');
  expect(html).toContain(text);
  expect(html).toContain('role="alert"');
  expect(html).not.toContain('Release payout');
});

it('says a sale already released, before and after pressing',()=>{
  expect(card(payout(['release_exists']))).toContain('This sale has already been released.');
  const after=card(payout(),{state:'denied',missing:['release_exists'],net_minor:null});
  expect(after).toContain('>Released<');
  expect(after).not.toContain('Release payout');
});

it('says a refused operator is not assigned, and an outage confirmed nothing',async()=>{
  vi.mocked(authenticatedRequest).mockRejectedValueOnce(new ApiError(403,'release_denied',''));
  await expect(releasePayout('current-access',payout().preview!,'money-operator','operation-2')).rejects.toMatchObject({status:403});
  const denied=card(payout(),null,'notAssigned');
  expect(denied).toContain('This sale is not assigned to you');
  expect(denied).toContain('role="alert"');
  expect(denied).not.toContain('Release payout');
  const outage=card(payout(),null,'unconfirmed');
  expect(outage).toContain('No release is confirmed');
  expect(outage).toContain('Release payout');
  state.locale='ar';
  expect(card(payout(),null,'notAssigned')).toContain('ليست مسندة إليك');
});

it('reuses one operation id per preview, remounts on access change and stores nothing in the browser',()=>{
  const source=readFileSync(new URL('./view.tsx',import.meta.url),'utf8');
  expect(source).toContain('key={session.access_fingerprint}');
  expect(source).toContain('attempt.current?.record!==record');
  expect(source).not.toMatch(/localStorage|sessionStorage/);
});
