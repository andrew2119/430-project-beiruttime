import { renderToStaticMarkup } from 'react-dom/server';
import { createHash } from 'node:crypto';
import { beforeEach, expect, it, vi } from 'vitest';

type Grant={organization_id:string;roles:string[];permissions:string[]};
const state=vi.hoisted(()=>({locale:'en' as 'en'|'ar',grants:[] as Grant[],asked:null as string|null,data:undefined as unknown,reads:[] as (unknown[]|null)[]}));
vi.mock('next/navigation',()=>({usePathname:()=>'/en/business/payout-account',useRouter:()=>({push:vi.fn(),replace:vi.fn(),prefetch:vi.fn()}),
  useSearchParams:()=>new URLSearchParams(state.asked?{organization_id:state.asked}:{})}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/features/identity/session',()=>({
  useSession:()=>({access_fingerprint:'current-access',principal:{actor:{subject_id:'owner-1',organization_id:null},roles:['dealer'],permissions:[],organization_grants:state.grants}}),
  useSessionState:()=>'authenticated',refreshSession:vi.fn(),signInHref:(path:string,locale:string)=>`/${locale}/account?next=${path}`,authenticatedRequest:vi.fn()
}));
vi.mock('@/features/business/components',()=>({BusinessTabs:()=><nav className="business-tabs"/>}));
vi.mock('@/features/brand-decisions/read',()=>({workspaceNamesRead:(ids:string)=>({key:['workspace-names',ids]})}));
vi.mock('@/features/two-factor/step-up',()=>({SensitiveProofForm:()=>null}));
vi.mock('@/features/two-factor/transport',()=>({factorStatus:vi.fn()}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:(read:{key:unknown[]}|null)=>{
  state.reads.push(read?[...read.key]:null);
  return {isPending:false,isError:false,isFetching:false,error:null,refetch:vi.fn(),data:read?.key[0]==='payout-recipients-v1'?state.data:undefined};
}}));
import { authenticatedRequest } from '@/features/identity/session';
import BusinessPayoutAccount from './business';
import RecipientPage from './page';
import { recipientRead } from './read';
import { changeBody, recordId, sendChange } from './change';

const owner:Grant={organization_id:'shop-1',roles:['dealer'],permissions:['business.stock.write','business.staff.manage']};
const staff:Grant={organization_id:'shop-1',roles:['dealer'],permissions:['business.stock.write']};
const saved={schema_version:1,state:'succeeded',revision:2,subject_id:'owner-1',organization_id:'shop-1',method:'whish',reference:'synthetic_shop'};
const request=vi.mocked(authenticatedRequest);
beforeEach(()=>{state.locale='en';state.grants=[owner];state.asked=null;state.data=saved;state.reads=[];vi.clearAllMocks();});

it('shows the shop owner the business payout account, read for that business, in both languages',()=>{
  const english=renderToStaticMarkup(<BusinessPayoutAccount/>);
  for(const text of ['Payout account','business-tabs','Current account: Whish Money · synthetic_shop','Whish Money','OMT Pay','Continue to verification'])expect(english).toContain(text);
  // A business is never paid to a bank.
  expect(english).not.toContain('>Bank<');
  expect(state.reads).toContainEqual(['payout-recipients-v1','current-access','owner-1','shop-1']);
  state.locale='ar';
  const arabic=renderToStaticMarkup(<BusinessPayoutAccount/>);
  for(const text of ['حساب الدفعات','الحساب الحالي','ويش موني','متابعة إلى التحقق'])expect(arabic).toContain(text);
});

it('refuses staff who are not owners, in both languages, without reading the account',()=>{
  state.grants=[staff];
  const english=renderToStaticMarkup(<BusinessPayoutAccount/>);
  expect(english).toContain('Only the shop owner can manage the payout account');
  expect(english).not.toContain('synthetic_shop');
  expect(english).not.toContain('Continue to verification');
  state.locale='ar';
  expect(renderToStaticMarkup(<BusinessPayoutAccount/>)).toContain('يمكن لمالك المتجر فقط إدارة حساب الدفعات');
  expect(state.reads.filter(key=>key?.[0]==='payout-recipients-v1')).toEqual([]);
});

it('opens the business asked for, and never one the person does not work for',()=>{
  state.grants=[owner,{organization_id:'shop-2',roles:['brand'],permissions:['business.staff.manage']}];
  state.asked='shop-2';state.data=undefined;
  renderToStaticMarkup(<BusinessPayoutAccount/>);
  expect(state.reads).toContainEqual(['payout-recipients-v1','current-access','owner-1','shop-2']);
  state.reads=[];state.asked='someone-else';
  renderToStaticMarkup(<BusinessPayoutAccount/>);
  expect(state.reads).toContainEqual(['payout-recipients-v1','current-access','owner-1','shop-1']);
  expect(state.reads.flat()).not.toContain('someone-else');
});

it('keeps the private seller page on the personal recipient, with a bank allowed',()=>{
  state.data={...saved,organization_id:null,method:'bank',reference:'synthetic_mine'};
  const page=renderToStaticMarkup(<RecipientPage/>);
  for(const text of ['Payout recipient','Current recipient: Bank · synthetic_mine','>Bank<'])expect(page).toContain(text);
  expect(state.reads).toContainEqual(['payout-recipients-v1','current-access','owner-1',null]);
});

it('reads a business account under that business and a personal one with no business',async()=>{
  request.mockResolvedValueOnce(saved).mockResolvedValueOnce({...saved,organization_id:null});
  const signal=new AbortController().signal;
  await recipientRead({owner:'current-access',subject:'owner-1',organization:'shop-1'}).ask(signal);
  await recipientRead({owner:'current-access',subject:'owner-1',organization:null}).ask(signal);
  expect(request.mock.calls.map(call=>call[0])).toEqual([
    '/api/web/v1/orders/v1/payout-recipients?organization_id=shop-1','/api/web/v1/orders/v1/payout-recipients']);
  // An answer for another business is never kept.
  request.mockResolvedValueOnce({...saved,organization_id:'shop-2'});
  await expect(recipientRead({owner:'current-access',subject:'owner-1',organization:'shop-1'}).ask(signal)).rejects.toThrow('invalid_recipient_response');
});

it('saves the business account under that business, bound to the business in the proof record',async()=>{
  const draft={method:'whish' as const,reference:'synthetic_shop'};
  const base={id:'op-1',subject:'owner-1',organization:'shop-1',expected:1,draft};
  const record=await recordId(base);
  expect(record).toBe(createHash('sha256').update(['payout-recipient.v1','op-1','owner-1','shop-1','whish','synthetic_shop'].join('\n')).digest('hex'));
  expect(await recordId({...base,organization:null})).toBe(createHash('sha256').update(['payout-recipient.v1','op-1','owner-1','-','whish','synthetic_shop'].join('\n')).digest('hex'));
  const body=changeBody({...base,record},'proof-1');
  expect(JSON.parse(body)).toMatchObject({operation_id:'op-1',subject_id:'owner-1',organization_id:'shop-1',expected_revision:1,method:'whish',reference:'synthetic_shop',proof_id:'proof-1'});
  request.mockResolvedValueOnce({...saved,operation_id:'op-1'});
  await sendChange('op-1',body,'current-access',false,'shop-1');
  expect(request.mock.calls[0]?.[0]).toBe('/api/web/v1/orders/v1/payout-recipients?organization_id=shop-1');
  expect(request.mock.calls[0]?.[1]).toMatchObject({method:'POST',body});
  request.mockClear();
  request.mockResolvedValueOnce({...saved,state:'pending',pending_reason:'operation_unknown'}).mockResolvedValueOnce({...saved,operation_id:'op-1'});
  await sendChange('op-1',body,'current-access',true,'shop-1');
  expect(request.mock.calls.map(call=>call[0])).toEqual([
    '/api/web/v1/orders/v1/payout-recipients/operations/op-1?organization_id=shop-1','/api/web/v1/orders/v1/payout-recipients?organization_id=shop-1']);
});
