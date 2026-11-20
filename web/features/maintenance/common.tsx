'use client';
import { useEffect, useRef, useState } from 'react';
import { Button, State } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';
import { authenticatedRequest } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import en from './en.json';
import ar from './ar.json';

export function useCopy() {
  const locale=useLocale();
  const copy:Record<string,string>=locale==='ar'?ar:en;
  return {locale,t:(key:string)=>copy[key]??copy.unknownState};
}
export function call<T>(scope:string,path:string,options:RequestInit={}) {
  return authenticatedRequest<T>('/api/web/v1/service-operations/v1/'+path,{...options,accessFingerprint:scope});
}
export function Recovery({error,retry}:{error:unknown;retry:()=>void}) {
  const {t}=useCopy();
  const code=error instanceof ApiError?error.status:503;
  return <State kind="error" title={t(code===403?'denied':'unavailable')} body={t(code===409?'stale':code===403?'deniedBody':'unavailableBody')}><Button onClick={retry}>{t('retry')}</Button></State>;
}
export function useWrite(scope:string,onDenied?:(error:unknown)=>void) {
  const [state,setState]=useState<{pending:boolean;error?:unknown;saved?:boolean;reference?:string}>({pending:false});
  const retained=useRef<{signature:string;key:string}|null>(null);
  const active=useRef(false);
  const life=useRef<AbortController|null>(null);
  useEffect(()=>{life.current=new AbortController();return ()=>life.current?.abort();},[]);
  async function save<T>(path:string,body:unknown,revision?:number,method=revision?'PUT':'POST') {
    if(active.current||!life.current||life.current.signal.aborted)return;
    const signature=JSON.stringify([path,body,revision]);
    if(retained.current&&retained.current.signature!==signature)return;
    retained.current??={signature,key:crypto.randomUUID()};
    const key=retained.current.key;
    active.current=true;setState({pending:true,reference:key});
    try {
      const result=await call<T>(scope,path,{method,signal:life.current.signal,headers:{'Content-Type':'application/json','Idempotency-Key':key,...(revision?{'If-Match':String(revision)}:{})},body:JSON.stringify(body)});
      if(life.current.signal.aborted)return;
      retained.current=null;setState({pending:false,saved:true});return result;
    } catch(error) {
      if(!life.current.signal.aborted) {
        if(error instanceof ApiError&&[401,403].includes(error.status))onDenied?.(error);
        if(error instanceof ApiError&&[400,401,403,409,422,428].includes(error.status))retained.current=null;
        setState({pending:false,error,reference:retained.current?.key});
      }
    } finally {active.current=false;}
  }
  return {...state,save,locked:state.pending||!!state.reference};
}
