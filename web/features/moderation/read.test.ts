import { describe, expect, it, vi } from 'vitest';
import { definePageRead } from '@/lib/page-speed/definition';
import { ApiError } from '@/lib/api/client';
import { startOperationRead } from './read';

const turn=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
function pendingRead() {
  let resolve!:(value:string)=>void;
  let reject!:(error:unknown)=>void;
  const promise=new Promise<string>((yes,no)=>{resolve=yes;reject=no;});
  const ask=vi.fn((signal:AbortSignal)=>{
    if(signal.aborted)throw new Error('Read cancelled');
    return promise;
  });
  const read=definePageRead({key:()=>['operations','current-access','case'],ask,warm:'open-only',fresh:0})();
  return {read,ask,resolve,reject};
}

describe('uncached operation read adapter',()=>{
  it('reads only on mount and returns the actual source answer',async()=>{
    const source=pendingRead(),complete=vi.fn();
    expect(source.ask).not.toHaveBeenCalled();
    const stop=startOperationRead(source.read,complete);
    await turn();
    expect(source.ask).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
    source.resolve('current source');
    await turn();
    expect(complete).toHaveBeenCalledWith({data:'current source'});
    stop();
  });
  it('aborts a replaced private read and ignores a late answer',async()=>{
    const old=pendingRead(),current=pendingRead(),complete=vi.fn();
    const stop=startOperationRead(old.read,complete);
    await turn();stop();
    expect(old.ask.mock.calls[0][0].aborted).toBe(true);
    const stopCurrent=startOperationRead(current.read,complete);
    old.resolve('old private answer');current.resolve('current source');
    await turn();
    expect(complete.mock.calls).toEqual([[{data:'current source'}]]);
    stopCurrent();
  });
  it('does not start a read cancelled before admission',async()=>{
    const source=pendingRead(),complete=vi.fn();
    startOperationRead(source.read,complete)();
    await turn();
    expect(source.ask).not.toHaveBeenCalled();
    expect(complete).not.toHaveBeenCalled();
  });
  it.each([403,503])('returns source failure %s without manufacturing an answer',async status=>{
    const source=pendingRead(),complete=vi.fn();
    const error=new ApiError(status,'unavailable','reference');
    const stop=startOperationRead(source.read,complete);
    await turn();source.reject(error);await turn();
    expect(complete.mock.calls).toEqual([[{error}]]);
    stop();
  });
  it('ignores a late error after access changes',async()=>{
    const source=pendingRead(),complete=vi.fn();
    const stop=startOperationRead(source.read,complete);
    await turn();stop();source.reject(new Error('Access changed'));await turn();
    expect(complete).not.toHaveBeenCalled();
  });
});
