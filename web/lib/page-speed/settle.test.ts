import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryObserver } from '@tanstack/react-query';
import { createReadScope, type ReadScope } from './scope';
import { definePageRead, optionsFor } from './definition';
import { SETTLE_MS } from './policy';
import { startSettle } from './settle';

class Doc extends EventTarget {readyState:DocumentReadyState = 'complete';}
let scope:ReadScope;
const clock = ()=>Date.now();
const pass = (ms:number)=>vi.advanceTimersByTime(ms);
beforeEach(()=>{vi.useFakeTimers();vi.stubGlobal('PerformanceObserver',undefined);scope = createReadScope('member:a');});
afterEach(()=>{scope.clear();vi.clearAllTimers();vi.useRealTimers();vi.unstubAllGlobals();});

describe('settle',()=>{
  it('a quiet page runs waiting work at once',()=>{
    const settle = startSettle(scope,new Doc() as unknown as Document,clock), run = vi.fn();
    expect(settle.quiet()).toBe(true);settle.after(run);expect(run).toHaveBeenCalledOnce();settle.stop();
  });
  it('waits for the document to finish, then for a quiet stretch',()=>{
    const doc = new Doc();doc.readyState = 'interactive';
    const settle = startSettle(scope,doc as unknown as Document,clock), run = vi.fn();
    settle.after(run);pass(SETTLE_MS*3);expect(run).not.toHaveBeenCalled();
    doc.readyState = 'complete';doc.dispatchEvent(new Event('readystatechange'));
    pass(SETTLE_MS-1);expect(run).not.toHaveBeenCalled();pass(1);expect(run).toHaveBeenCalledOnce();settle.stop();
  });
  it('a read a view is waiting for keeps the page busy; a warm with no view does not',async()=>{
    let answer:(value:number)=>void = ()=>{};
    const read = definePageRead({key:()=>['settle-read'],ask:()=>new Promise<number>(resolve=>{answer = resolve;}),warm:'safe',fresh:'now'})();
    const settle = startSettle(scope,new Doc() as unknown as Document,clock), run = vi.fn();
    const observer = new QueryObserver(scope.client,optionsFor(scope,read)), release = observer.subscribe(()=>{});
    settle.after(run);expect(run).not.toHaveBeenCalled();
    pass(SETTLE_MS*2);expect(run).not.toHaveBeenCalled();
    answer(1);await vi.waitFor(()=>expect(observer.getCurrentResult().isSuccess).toBe(true));
    pass(SETTLE_MS);expect(run).toHaveBeenCalledOnce();
    release();observer.destroy();settle.stop();
  });
  it('withdrawn or stopped work never runs',()=>{
    const doc = new Doc();doc.readyState = 'loading';
    const settle = startSettle(scope,doc as unknown as Document,clock), kept = vi.fn(), withdrawn = vi.fn();
    settle.after(kept);settle.after(withdrawn)();doc.readyState = 'complete';pass(SETTLE_MS*2);
    expect(kept).toHaveBeenCalledOnce();expect(withdrawn).not.toHaveBeenCalled();
    settle.stop();const late = vi.fn();settle.after(late);expect(late).not.toHaveBeenCalled();
  });
});
