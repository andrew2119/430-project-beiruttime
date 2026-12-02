import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
import en from './en.json';
import ar from './ar.json';

const state=vi.hoisted(()=>({locale:'en' as 'en'|'ar',query:{} as Record<string,unknown>}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/features/identity/session',()=>({authenticatedRequest:vi.fn()}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({refetch:vi.fn(),...state.query})}));
vi.mock('@beirut-time/ui/foundation',async()=>{
 const {formatBeirutDateTime}=await vi.importActual<typeof import('@beirut-time/ui/foundation')>('@beirut-time/ui/foundation');
 const box=(tag:string)=>{
  const Box=({children}:{children?:ReactNode})=>createElement(tag,null,children);
  return Box;
 };
 return {
  Badge:box('b'),Card:box('article'),
  Button:({children,disabled}:{children?:ReactNode;disabled?:boolean})=>createElement('button',{disabled},children),
  State:({title,children}:{title:string;children?:ReactNode})=>createElement('section',null,title,children),
  Textarea:({label}:{label:string})=>createElement('label',null,label),
  formatBeirutDateTime,
 };
});
import OrderChanges, { problem } from './changes';

const asked={change_id:'c1',order_id:'o1',state:'asked',request:'Use the blue strap.',reply:'',asked_at:'2026-11-30T03:00:00+00:00',answered_at:null};
const render=()=>renderToStaticMarkup(createElement(OrderChanges,{scope:'s',order:'o1',organization:''}));

describe('change requests on an order',()=>{
 beforeEach(()=>{state.locale='en';state.query={};});

 it('offers the buyer a request on an open order with none yet',()=>{
  state.query={data:{role:'buyer',can_ask:true,can_answer:false,can_accept:true,items:[]}};
  const html=render();
  for(const text of [en.panel,en.terms,en.askLabel,en.send])expect(html).toContain(text);
 });
 it('says nothing on an order that has no request and cannot take one',()=>{
  state.query={data:{role:'buyer',can_ask:false,can_answer:false,can_accept:false,items:[]}};
  expect(render()).toBe('');
 });
 it('shows a waiting request to the buyer without answer buttons',()=>{
  state.locale='ar';
  state.query={data:{role:'buyer',can_ask:false,can_answer:false,can_accept:true,items:[asked]}};
  const html=render();
  for(const text of [ar.asked,asked.request,ar.waiting])expect(html).toContain(text);
  for(const text of [ar.accept,ar.decline,ar.send])expect(html).not.toContain(text);
 });
 it('lets staff who may answer accept or decline an open order, and only decline a closed one',()=>{
  state.query={data:{role:'business',can_ask:false,can_answer:true,can_accept:true,items:[asked]}};
  expect(render()).toContain(en.accept);
  state.query={data:{role:'business',can_ask:false,can_answer:true,can_accept:false,items:[asked]}};
  const closed=render();
  expect(closed).not.toContain(en.accept);
  for(const text of [en.decline,en.closed])expect(closed).toContain(text);
 });
 it('shows the answer once the business has given it',()=>{
  state.query={data:{role:'buyer',can_ask:true,can_answer:false,can_accept:true,items:[{...asked,state:'accepted',reply:'Blue it is.',answered_at:'2026-11-30T04:00:00+00:00'}]}};
  const html=render();
  for(const text of [en.accepted,en.reply,'Blue it is.',en.answeredAt])expect(html).toContain(text);
 });
 it('offers a retry when the requests cannot load',()=>{
  state.query={error:new ApiError(503,'unavailable','r')};
  const html=render();
  for(const text of [en.unavailable,en.retry])expect(html).toContain(text);
 });
 it('keeps requests it could not read again and says they may be out of date',()=>{
  const data={role:'buyer',can_ask:false,can_answer:false,can_accept:true,items:[asked]};
  state.query={data,error:new ApiError(503,'unavailable','r')};
  const kept=render();
  for(const text of [asked.request,en.stale,en.retry])expect(kept).toContain(text);
  state.query={data,error:new ApiError(403,'forbidden','r')};
  expect(render()).not.toContain(asked.request);
 });
 it('lets nothing be sent from requests it could not read again',()=>{
  state.query={data:{role:'buyer',can_ask:true,can_answer:false,can_accept:true,items:[]}};
  expect(render()).not.toContain('disabled=""');
  const loaded=state.query;
  state.query={...loaded,error:new ApiError(503,'unavailable','r')};
  expect(render()).toContain('disabled=""');
  state.query={...loaded,isFetching:true};
  expect(render()).toContain('disabled=""');
 });
 it('explains a refused command in plain words',()=>{
  expect(problem(new ApiError(409,'change_answered','r'),en)).toBe(en.errorAnswered);
  expect(problem(new ApiError(409,'stale','r'),en)).toBe(en.errorMoved);
  expect(problem(new ApiError(403,'forbidden','r'),en)).toBe(en.errorDenied);
  expect(problem(new Error('offline'),en)).toBe(en.failed);
 });
 it('has the same words in both languages',()=>{
  expect(Object.keys(ar)).toEqual(Object.keys(en));
 });
});
