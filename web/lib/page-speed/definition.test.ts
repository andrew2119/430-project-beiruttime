import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryObserver } from '@tanstack/react-query';
import { createReadScope, type ReadScope } from './scope';
import { FRESH, definePageRead, definePagedRead, failedOnScreen, isPageLoad, isPagedRead, optionsFor, pagedOptionsFor, warmAnyRead, warmPageRead } from './definition';
import { ANSWER_FRESH_MS } from './policy';
const scopes:ReadScope[] = [];
const scope = (key='member:a')=>{const value = createReadScope(key);scopes.push(value);return value;};
afterEach(()=>{for (const value of scopes.splice(0)) value.clear();vi.restoreAllMocks();});
type Page = {rows:string[];next:number|null};
const listing = definePagedRead({key:(query:string)=>['paged-example',query],ask:async(_signal:AbortSignal,page:number,query:string):Promise<Page>=>({rows:[`${query}:${page}`],next:page < 2 ? page+1 : null}),first:0,next:(last:Page)=>last.next,warm:'safe',fresh:'list'});
describe('one freshness clock per read',()=>{
  it('names a clock from the policy, and every view of the read shares it',()=>{
    const read = definePageRead({key:(id:string)=>['clock',id],ask:async()=>1,warm:'safe',fresh:'moment'});
    expect(read('a').fresh).toBe(FRESH.moment);expect(read('b').fresh).toBe(FRESH.moment);
    expect(definePageRead({key:()=>['clock'],ask:async()=>1,warm:'safe',fresh:'now'})().fresh).toBe(0);
    expect(definePageRead({key:()=>['clock'],ask:async()=>1,warm:'safe'})().fresh).toBe(ANSWER_FRESH_MS);
  });
  it('refuses an unknown clock name or a clock longer than the list clock',()=>{
    expect(()=>definePageRead({key:()=>['clock'],ask:async()=>1,warm:'safe',fresh:'forever' as never})).toThrow('Invalid page read policy');
    expect(()=>definePageRead({key:()=>['clock'],ask:async()=>1,warm:'safe',fresh:'toString' as never})).toThrow('Invalid page read policy');
    expect(()=>definePagedRead({key:()=>['clock'],ask:async()=>1,first:0,next:()=>null,warm:'safe',fresh:ANSWER_FRESH_MS+1})).toThrow('Invalid page read policy');
    expect(()=>definePagedRead({key:()=>['clock'],ask:async()=>1,first:0,next:()=>null,warm:'sometimes' as never})).toThrow('Invalid page read policy');
  });
});
describe('paged reads',()=>{
  it('are told apart from single reads and keep their own cache key',()=>{
    const current = scope(), read = listing('gold');
    expect(isPagedRead(read)).toBe(true);expect(isPagedRead(definePageRead({key:()=>['single'],ask:async()=>1,warm:'safe'})())).toBe(false);
    expect(pagedOptionsFor(current,read).queryKey).toEqual(['bt-page','member:a','paged','paged-example','gold']);expect(Object.isFrozen(read)).toBe(true);
  });
  it('a warm asks only the first page, and a view of the read finds it already there',async()=>{
    const current = scope(), ask = vi.fn(async(_signal:AbortSignal,page:number):Promise<Page>=>({rows:[String(page)],next:page+1}));
    const read = definePagedRead({key:()=>['warm-first'],ask,first:0,next:(last:Page)=>last.next,warm:'safe'})();
    await warmAnyRead(current,read);expect(ask).toHaveBeenCalledOnce();expect(ask.mock.calls[0][1]).toBe(0);
    const held = current.client.getQueryData<{pages:Page[];pageParams:number[]}>(pagedOptionsFor(current,read).queryKey);expect(held?.pages).toEqual([{rows:['0'],next:1}]);expect(held?.pageParams).toEqual([0]);
    await warmAnyRead(current,read);expect(ask).toHaveBeenCalledOnce();
  });
  it('an open-only paged read is never warmed, and a cleared scope asks nothing',async()=>{
    const ask = vi.fn(async()=>({rows:[],next:null})), read = definePagedRead({key:()=>['private-list'],ask,first:0,next:()=>null,warm:'open-only'})();
    await warmAnyRead(scope(),read);const cleared = scope('member:b');cleared.clear();await warmAnyRead(cleared,listing('x'));expect(ask).not.toHaveBeenCalled();
  });
});
describe('a warm never asks behind a failed view on screen',()=>{
  it('skips the read while a failed view is mounted, and warms again once it leaves',async()=>{
    const current = scope(), ask = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(2);
    const read = definePageRead({key:()=>['failed'],ask,warm:'safe',fresh:'now'})(), options = optionsFor(current,read);
    const observer = new QueryObserver(current.client,options), release = observer.subscribe(()=>{});
    await vi.waitFor(()=>expect(observer.getCurrentResult().isError).toBe(true));expect(failedOnScreen(current,options.queryKey)).toBe(true);
    await warmPageRead(current,read);expect(ask).toHaveBeenCalledOnce();
    release();observer.destroy();expect(failedOnScreen(current,options.queryKey)).toBe(false);await warmPageRead(current,read);expect(ask).toHaveBeenCalledTimes(2);
  });
  it('a page load is a page read some view is waiting for; a warm with no view is background work',()=>{
    expect(isPageLoad({queryKey:['bt-page','member:a','x'],getObserversCount:()=>1})).toBe(true);
    expect(isPageLoad({queryKey:['bt-page','member:a','x'],getObserversCount:()=>0})).toBe(false);
    expect(isPageLoad({queryKey:['other'],getObserversCount:()=>2})).toBe(false);
  });
});
