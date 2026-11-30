import {beforeEach, expect, it, vi} from 'vitest';
import {Children, isValidElement, type ReactElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {Button} from '@beirut-time/ui/foundation';
import type {PrivateConsent} from '@contracts/contracts-eligibility/consent';
import {ApiError} from '@/lib/api/client';
import {ConsentForm} from './consent-view';
import copy from './en.json';

type Answer={page:number;total:number;consents:PrivateConsent[]};
const fixture=vi.hoisted(()=>({
  slots:[] as unknown[], position:0,
  query:{data:undefined as Answer|undefined,error:null as Error|null,isError:false,isFetching:false,isSuccess:false,isFetchedAfterMount:false,refetch:vi.fn()},
  request:vi.fn(), question:vi.fn(),
}));
vi.mock('react',async()=>({...await vi.importActual<typeof import('react')>('react'),
  useState:(initial:unknown)=>{const slot=fixture.position++;if(!(slot in fixture.slots))fixture.slots[slot]=initial;
    return [fixture.slots[slot],(next:unknown)=>{fixture.slots[slot]=typeof next==='function'?next(fixture.slots[slot]):next;}];},
  useRef:(initial:unknown)=>{const slot=fixture.position++;fixture.slots[slot]??={current:initial};return fixture.slots[slot];},
}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=> 'en'}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:(read:{key:unknown})=>{fixture.question(read.key);return fixture.query;}}));
vi.mock('../identity/session',()=>({authenticatedRequest:fixture.request,signInHref:()=>'/en/account',useSession:()=>null,useSessionState:()=> 'signed-out',refreshSession:vi.fn()}));
vi.mock('next/navigation',()=>({usePathname:()=>'/en/consent'}));
vi.mock('next/link',()=>({default:'a'}));

const one={id:'first-record',revision:7,status:'active',request_id:'one-request',brand_id:'brand',request_revision:2} as PrivateConsent;
const two={...one,id:'another-record',revision:8};
const first:Answer={page:0,total:26,consents:[one]};
const second:Answer={page:1,total:26,consents:[two]};
const draw=(scope='current-scope')=>{fixture.position=0;return ConsentForm({fingerprint:scope,binding:{}});};
const paint=(scope?:string)=>renderToStaticMarkup(draw(scope));
type Element=ReactElement<Record<string,unknown>>;
function elements(node:unknown):Element[]{
  if(!isValidElement(node))return [];
  const element=node as Element;
  return [element,...Children.toArray(element.props.children as never).flatMap(elements)];
}
function action(label:string){return elements(draw()).find(node=>node.type===Button&&node.props.children===label);}
function press(label:string){const control=action(label);expect(control).toBeDefined();return (control!.props.onClick as ()=>unknown)();}
function query(data?:Answer,error:Error|null=null,isFetching=false){Object.assign(fixture.query,{data,error,isError:!!error,isFetching,isSuccess:!!data&&!error,isFetchedAfterMount:!!data&&!isFetching});}

beforeEach(()=>{fixture.slots=[];fixture.request.mockReset();fixture.question.mockClear();fixture.query.refetch.mockReset();query(first);});

it('keeps same-scope rows and the navigation during a slow Next, with a usable reverse and no stale write',()=>{
  press(copy.next);query(undefined,null,true);
  const waiting=paint();expect(waiting).toContain(one.id);expect(waiting).toContain('Previous records are shown for reference only.');
  expect(waiting).not.toContain('bt-row-skeleton');expect(waiting.match(/<nav\b/g)).toHaveLength(1);
  expect(action(copy.withdraw)?.props.disabled).toBe(true);
  const mark=vi.fn();(action(copy.next)!.props.ref as (node:unknown)=>void)({setAttribute:mark});
  expect(mark).toHaveBeenCalledWith('aria-disabled','true');press(copy.next);expect(fixture.question.mock.lastCall?.[0]).toEqual(['consent','current-scope',1]);
  press(copy.previous);query(first);expect(paint()).toContain(one.id);expect(fixture.question.mock.lastCall?.[0]).toEqual(['consent','current-scope',0]);
  press(copy.next);query(second);expect(paint()).toContain(two.id);expect(paint()).not.toContain(one.id);
});

it('retains display-only rows after a transient page error, but not after refusal or a scoped remount',()=>{
  press(copy.next);query(undefined,new ApiError(503,'unavailable',''));
  expect(paint()).toContain(one.id);expect(paint()).toContain('role="alert"');expect(action(copy.withdraw)?.props.disabled).toBe(true);
  query(undefined,new ApiError(403,'denied',''));expect(paint()).not.toContain(one.id);
  query(undefined,null,true);expect(paint()).not.toContain(one.id);expect(action(copy.previous)?.props.disabled).toBe(true);
  query(second);expect(paint()).toContain(two.id);expect(action(copy.previous)?.props.disabled).toBe(false);
  // An access fingerprint change remounts the keyed form, just as closing it does.
  fixture.slots=[];query(undefined,null,true);expect(paint('new-scope')).not.toContain(one.id);
  expect(fixture.question.mock.lastCall?.[0]).toEqual(['consent','new-scope',0]);
});

it('reconciles a refused revision without retrying or claiming a withdrawal fence',async()=>{
  fixture.request.mockRejectedValueOnce(new ApiError(409,'stale_consent',''));
  press(copy.withdraw);await vi.waitFor(()=>expect(fixture.query.refetch).toHaveBeenCalledOnce());
  const refused=paint();expect(refused).toContain(copy.stale_consent);expect(refused).toContain(copy.active);
  expect(refused).not.toContain(copy.withdrawalLocal);expect(action(copy.retryWithdrawal)).toBeUndefined();expect(action(copy.withdraw)).toBeUndefined();
  query({...first,consents:[{...one,revision:8}]});press(copy.withdraw);
  await vi.waitFor(()=>expect(fixture.request).toHaveBeenCalledTimes(2));
  const [before,after]=fixture.request.mock.calls;
  expect(before[1].body).toBe('{"expected_revision":7}');expect(after[1].body).toBe('{"expected_revision":8}');
  expect(before[1].headers['Idempotency-Key']).not.toBe(after[1].headers['Idempotency-Key']);
});

it('retries an uncertain withdrawal with the same access, revision and idempotency reference',async()=>{
  fixture.request.mockRejectedValueOnce(new ApiError(503,'unavailable','')).mockResolvedValueOnce({consent:{...one,revision:8,status:'withdrawal_pending'}});
  press(copy.withdraw);await vi.waitFor(()=>expect(action(copy.retryWithdrawal)).toBeDefined());
  const uncertain=paint();expect(uncertain).toContain(copy.active);expect(uncertain).not.toContain(copy.withdrawalLocal);expect(uncertain).not.toContain(copy.withdrawal_pending);
  press(copy.retryWithdrawal);await vi.waitFor(()=>expect(fixture.query.refetch).toHaveBeenCalledOnce());
  expect(fixture.request).toHaveBeenCalledTimes(2);expect(fixture.request.mock.calls[1]).toEqual(fixture.request.mock.calls[0]);
  expect(fixture.request.mock.calls[0]).toEqual(['/api/web/v1/eligibility/v1/consents/first-record/withdraw',expect.objectContaining({method:'POST',accessFingerprint:'current-scope',body:'{"expected_revision":7}'})]);
  const reference=fixture.request.mock.calls[0][1].headers['Idempotency-Key'];
  expect(paint()).toContain(copy.withdrawal_pending);expect(action(copy.retryWithdrawal)).toBeUndefined();
  query({...first,consents:[{...one,revision:8,status:'withdrawal_pending'}]});
  expect(paint()).toContain(`<bdi dir="ltr">${reference}</bdi>`);expect(paint()).toContain(copy.withdrawal_pending);
  expect(action(copy.withdraw)).toBeUndefined();expect(action(copy.retryWithdrawal)).toBeUndefined();
  query({...first,consents:[{...one,revision:8,status:'withdrawn'}]});
  expect(paint()).toContain(`<bdi dir="ltr">${reference}</bdi>`);expect(paint()).toContain(copy.withdrawn);
  query({...first,consents:[two]});expect(paint()).not.toContain(reference);
});
