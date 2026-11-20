import {beforeEach,expect,it,vi} from 'vitest';
import {Children,isValidElement,type ReactElement} from 'react';
import {Button,Input} from '@beirut-time/ui/foundation';
import type {MaximumQuote} from './maximum-api';
import {ApiError} from '@/lib/api/client';
import ProxyBidSlot,{MaximumForm} from './proxy-bid';
const source=vi.hoisted(()=>({current:{} as Record<string,unknown>}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>source.current}));
vi.mock('./slot-read',()=>({useSlotAuction:()=>source.current}));
vi.mock('@tanstack/react-query',()=>({useQuery:()=>source.current}));
const hooks=vi.hoisted(()=>({slots:[] as unknown[],cursor:0,effects:[] as (()=>unknown)[]}));
const api=vi.hoisted(()=>({readOwnMaximum:vi.fn(),lookupMaximum:vi.fn(),sendMaximum:vi.fn(),reviewMaximum:vi.fn()}));
vi.mock('./maximum-api',async()=>({...await vi.importActual('./maximum-api'),...api}));
vi.mock('./session',()=>({useBuyerSession:()=>({state:'authenticated',signedIn:true,subjectId:'buyer-a',fingerprint:'access-a',roles:['buyer'],organizationId:null})}));
vi.mock('react',async()=>({...await vi.importActual('react'),useEffect:(effect:()=>unknown,deps:unknown[])=>{const at=hooks.cursor++;const old=hooks.slots[at] as unknown[]|undefined;if(!old||deps.some((value,i)=>value!==old[i])){hooks.slots[at]=deps;hooks.effects.push(effect);}},useRef:(initial:unknown)=>{const at=hooks.cursor++;if(!(at in hooks.slots))hooks.slots[at]={current:initial};return hooks.slots[at];},useState:(initial:unknown)=>{const at=hooks.cursor++;if(!(at in hooks.slots))hooks.slots[at]=initial;return [hooks.slots[at],(value:unknown)=>{hooks.slots[at]=typeof value==='function'?value(hooks.slots[at]):value;}];}}));
type Node=ReactElement<Record<string,unknown>>;
function nodes(value:unknown):Node[]{if(!isValidElement(value))return [];const node=value as Node;return [node,...Children.toArray(node.props.children as never).flatMap(nodes)];}
const quote={auction_revision:3,amount_minor:450000,buyer_fee_minor:13500,total_minor:463500,currency:'USD',fee_quote_id:'quote-a',expires_at:'2099-01-01T00:00:00Z'};
const getQuote=vi.fn(async()=>quote as MaximumQuote);
function draw(lifecycle:'live'|'ended'|'unavailable'='live',locale:'en'|'ar'='en') {
  hooks.cursor=0;
  const boundary=MaximumForm({auctionId:'auction-a',revision:3,currency:'USD',locale,lifecycle,onRefresh:()=>{},getQuote});
  return (boundary.type as (props:unknown)=>Node)(boundary.props);
}
async function effects(){for(const effect of hooks.effects.splice(0))effect();await Promise.resolve();await Promise.resolve();}
async function submit(){const form=nodes(draw()).find(node=>node.type==='form')!;(form.props.onSubmit as (event:unknown)=>void)({preventDefault(){}});await Promise.resolve();await Promise.resolve();await Promise.resolve();}
beforeEach(()=>{hooks.slots=[];hooks.effects=[];vi.clearAllMocks();vi.stubGlobal('navigator',{onLine:true});api.readOwnMaximum.mockResolvedValue({revision:3,amount_minor:null,active:false});api.reviewMaximum.mockResolvedValue(undefined);});
it('a returned older revision never enables preview or submission',async()=>{
  api.readOwnMaximum.mockResolvedValue({revision:2,amount_minor:450000,active:true});draw();await effects();
  expect(nodes(draw()).find(node=>node.type===Input)?.props.disabled).toBe(true);
  await submit();expect(getQuote).not.toHaveBeenCalled();expect(api.sendMaximum).not.toHaveBeenCalled();
});
it('keeps an uncertain reference through close and language change, then checks that receipt',async()=>{
  draw();await effects();
  (nodes(draw()).find(node=>node.type===Input)!.props.onValueChange as (value:string)=>void)('4500');
  await submit();api.sendMaximum.mockRejectedValue(new Error('response_lost'));await submit();
  const pending=api.sendMaximum.mock.calls[0][1];
  const ended=draw('ended','ar');expect(nodes(ended).some(node=>node.type==='form')).toBe(false);
  expect(JSON.stringify(ended)).toContain(pending.key);
  api.lookupMaximum.mockResolvedValueOnce({state:'pending'}).mockResolvedValueOnce({state:'accepted'});
  const check=()=>nodes(draw('ended','ar')).find(node=>node.type===Button&&node.props.onClick)!;
  await (check().props.onClick as ()=>Promise<void>)();await Promise.resolve();await Promise.resolve();
  expect(JSON.stringify(draw('ended'))).toContain(pending.key);
  await (check().props.onClick as ()=>Promise<void>)();await Promise.resolve();await Promise.resolve();
  expect(api.lookupMaximum.mock.calls[0].slice(0,3)).toEqual(['auction-a',pending,'buyer-a']);
  expect(api.lookupMaximum.mock.calls[1][1]).toBe(pending);expect(api.sendMaximum).toHaveBeenCalledTimes(1);
  expect(nodes(draw('ended')).some(node=>node.type===Button&&node.props.onClick)).toBe(false);
});

it.each([401,403])('clears private content on receipt denial %s and retains recovery reference',async status=>{
  api.readOwnMaximum.mockResolvedValue({revision:3,amount_minor:440000,active:true});
  draw();await effects();
  (nodes(draw()).find(node=>node.type===Input)!.props.onValueChange as (value:string)=>void)('4500');
  await submit();api.sendMaximum.mockRejectedValue(new Error('response_lost'));await submit();
  const pending=api.sendMaximum.mock.calls[0][1];
  api.lookupMaximum.mockRejectedValueOnce(new ApiError(status,'denied',''));
  const check=nodes(draw()).find(node=>node.type===Button&&node.props.onClick)!;
  await (check.props.onClick as ()=>Promise<void>)();await Promise.resolve();await Promise.resolve();
  for(const locale of ['en','ar'] as const) {
    const denied=draw('live',locale);
    expect(nodes(denied).some(node=>node.type===Input)).toBe(false);
    expect(JSON.stringify(denied)).not.toContain('440000');
    expect(JSON.stringify(denied)).not.toContain('proxy-quote');
    expect(JSON.stringify(denied)).toContain(pending.key);
  }
  await submit();expect(api.sendMaximum).toHaveBeenCalledTimes(1);expect(getQuote).toHaveBeenCalledTimes(1);
  api.lookupMaximum.mockResolvedValueOnce({state:'accepted'});
  const recover=nodes(draw()).find(node=>node.type===Button&&node.props.onClick)!;
  await (recover.props.onClick as ()=>Promise<void>)();await Promise.resolve();await Promise.resolve();
  expect(api.lookupMaximum.mock.calls[1][1]).toBe(pending);
  expect(nodes(draw()).some(node=>node.type===Input)).toBe(false);
});

it.each([401,403])('clears private content on preview denial %s',async status=>{
  api.readOwnMaximum.mockResolvedValue({revision:3,amount_minor:440000,active:true});
  draw();await effects();
  (nodes(draw()).find(node=>node.type===Input)!.props.onValueChange as (value:string)=>void)('4500');
  getQuote.mockRejectedValueOnce(new ApiError(status,'denied',''));
  await submit();
  for(const locale of ['en','ar'] as const) {
    const denied=draw('live',locale);
    expect(nodes(denied).some(node=>node.type===Input)).toBe(false);
    expect(JSON.stringify(denied)).not.toContain('440000');
  }
  await submit();expect(getQuote).toHaveBeenCalledTimes(1);expect(api.sendMaximum).not.toHaveBeenCalled();
});

it.each(['review','submit'] as const)('clears private content on %s access denial and preserves the reference',async stage=>{
  api.readOwnMaximum.mockResolvedValue({revision:3,amount_minor:440000,active:true});
  draw();await effects();
  (nodes(draw()).find(node=>node.type===Input)!.props.onValueChange as (value:string)=>void)('4500');
  await submit();
  if(stage==='review') api.reviewMaximum.mockRejectedValueOnce(new ApiError(403,'denied',''));
  else api.sendMaximum.mockRejectedValueOnce(new ApiError(403,'denied',''));
  await submit();
  const pending=(stage==='submit'?api.sendMaximum.mock.calls[0][1].key:undefined);
  for(const locale of ['en','ar'] as const) {
    const denied=draw('live',locale);
    expect(nodes(denied).some(node=>node.type===Input)).toBe(false);
    expect(JSON.stringify(denied)).not.toContain('440000');
    expect(JSON.stringify(denied)).not.toContain('proxy-quote');
    if(pending) expect(JSON.stringify(denied)).toContain(pending);
  }
  await submit();expect(getQuote).toHaveBeenCalledTimes(1);
  expect(api.sendMaximum).toHaveBeenCalledTimes(stage==='submit'?1:0);
});

it.each([{}, {items:[]}, {items:[{id:'invalid'}]}])('keeps the form boundary mounted across missing or invalid source %j',data=>{
  const auction={id:'00000000-0000-4000-8000-000000000006',listing_id:'listing-a',currency:'USD',revision:3,status:'live'};
  const refetch=vi.fn();
  function slot() {
    hooks.cursor=0;
    const boundary=ProxyBidSlot({locale:'en',resourceId:'listing-a'});
    const content=(boundary.type as (props:unknown)=>Node)(boundary.props);
    return (content.type as (props:unknown)=>Node)(content.props);
  }
  source.current={data:{items:[auction]},isSuccess:true,refetch};
  const first=slot();
  expect(first.type).toBe(MaximumForm);
  source.current={data,isSuccess:true,refetch};
  const missing=slot();
  expect(missing.type).toBe(first.type);
  expect(missing.key).toBe(first.key);
  expect(missing.props.auctionId).toBe(first.props.auctionId);
  expect(missing.props.lifecycle).toBe('unavailable');
  source.current={data:{items:[auction]},isSuccess:true,refetch};
  expect(slot().props.lifecycle).toBe('live');
});

it('keeps receipt recovery available during source outage without admitting a new bid',async()=>{
  draw();await effects();
  (nodes(draw()).find(node=>node.type===Input)!.props.onValueChange as (value:string)=>void)('4500');
  await submit();api.sendMaximum.mockRejectedValue(new Error('response_lost'));await submit();
  const pending=api.sendMaximum.mock.calls[0][1];
  const unavailable=draw('unavailable','ar');
  expect(nodes(unavailable).some(node=>node.type==='form')).toBe(false);
  expect(JSON.stringify(unavailable)).toContain(pending.key);
  api.lookupMaximum.mockResolvedValueOnce({state:'accepted'});
  const check=nodes(unavailable).find(node=>node.type===Button&&node.props.onClick&&node.props.variant!=='outline')!;
  await (check.props.onClick as ()=>Promise<void>)();await Promise.resolve();await Promise.resolve();
  expect(api.lookupMaximum.mock.calls[0][1]).toBe(pending);
  expect(api.sendMaximum).toHaveBeenCalledTimes(1);
});

it('recovers from fee review denial with a fresh preview and no nonexistent receipt lookup',async()=>{
  draw();await effects();
  (nodes(draw()).find(node=>node.type===Input)!.props.onValueChange as (value:string)=>void)('4500');
  await submit();api.reviewMaximum.mockRejectedValueOnce(new ApiError(403,'denied',''));await submit();
  expect(api.sendMaximum).not.toHaveBeenCalled();expect(api.lookupMaximum).not.toHaveBeenCalled();
  expect(JSON.stringify(draw())).not.toContain('Request reference');
  const retry=nodes(draw()).find(node=>node.type===Button&&node.props.variant==='outline')!;
  (retry.props.onClick as ()=>void)();draw();await effects();
  (nodes(draw()).find(node=>node.type===Input)!.props.onValueChange as (value:string)=>void)('4500');
  await submit();await submit();expect(api.sendMaximum).toHaveBeenCalledTimes(1);
});
it('keeps own ceiling and status visible after close without a bid form',async()=>{
  api.readOwnMaximum.mockResolvedValue({revision:3,amount_minor:440000,active:false});
  draw();await effects();
  const ended=draw('ended');
  expect(nodes(ended).some(node=>node.type==='form')).toBe(false);
  expect(JSON.stringify(ended)).toContain('Your stored ceiling');
  expect(JSON.stringify(ended)).toContain('Outbid ceiling');
});
it('retries uncertain fee review with the same review reference before submitting the bid',async()=>{
  draw();await effects();
  (nodes(draw()).find(node=>node.type===Input)!.props.onValueChange as (value:string)=>void)('4500');
  await submit();api.reviewMaximum.mockRejectedValueOnce(new Error('test-response-lost'));await submit();
  const reference=api.reviewMaximum.mock.calls[0][1];
  expect(api.sendMaximum).not.toHaveBeenCalled();
  await submit();
  expect(api.reviewMaximum.mock.calls[1][1]).toBe(reference);
  expect(api.lookupMaximum).not.toHaveBeenCalled();expect(api.sendMaximum).toHaveBeenCalledTimes(1);
});
