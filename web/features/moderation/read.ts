'use client';
import { useCallback, useEffect, useState } from 'react';
import type { PageRead } from '@/lib/page-speed/definition';

type Answer<T> = {read:PageRead<T>|null;generation:number;data?:T;error?:unknown};

/** A replaced read cannot deliver either its answer or its error. */
export function startOperationRead<T>(read:PageRead<T>,complete:(answer:{data?:T;error?:unknown})=>void) {
  const controller=new AbortController();
  void Promise.resolve().then(()=>{
    if(controller.signal.aborted)return;
    return read.ask(controller.signal);
  }).then(data=>{
    if(!controller.signal.aborted)complete({data});
  },error=>{
    if(!controller.signal.aborted)complete({error});
  });
  return ()=>controller.abort();
}

/** Uncached adapter until the root mounts the shared read scope on these routes. */
export function useOperationRead<T>(read:PageRead<T>|null) {
  const [generation,setGeneration]=useState(0);
  const [answer,setAnswer]=useState<Answer<T>>({read:null,generation:-1});
  useEffect(()=>{
    if(!read)return;
    return startOperationRead(read,result=>setAnswer({read,generation,...result}));
  },[read,generation]);
  const refresh=useCallback(()=>setGeneration(value=>value+1),[]);
  const current=read!==null && answer.read===read && answer.generation===generation;
  return {data:current&&!answer.error?answer.data:undefined,error:current?answer.error:undefined,loading:read!==null&&!current,refresh};
}
