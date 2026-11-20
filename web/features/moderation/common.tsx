'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { definePageRead } from '@/lib/page-speed/definition';
import { useOperationRead } from './read';
import type { LucideIcon } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useSession } from '@/features/identity/session';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { DestinationLink } from '@/shell/foundation/destination';
import type { NavigationDestination } from '@/shell/navigation-icon';
import { useLocale } from '@/shell/locale-context';
import { ApiError } from '@/lib/api/client';
import { Button, ButtonLink, RowSkeleton, State } from '@beirut-time/ui/foundation';
import en from './en.json';
import ar from './ar.json';
import { operationsRequest } from './api';

export function useCopy() { const locale=useLocale(); const dictionary:Record<string,string>=locale==='ar'?ar:en; return {locale,t:(key:string)=>dictionary[key]??dictionary.unknownState}; }

type HeaderAction = {id:string;label:string;icon:LucideIcon;busy?:boolean;disabled?:boolean;onSelect?:()=>void};

export function FeatureFrame({title,intro,children,actions}:{title:string;intro:string;children:React.ReactNode;actions?:HeaderAction[]}) {
  const {locale,t}=useCopy();
  const pathname=usePathname().replace(/^\/(en|ar)(?=\/|$)/,'');
  const roles=useSession()?.principal.roles??[];
  const entries:{id:string;key:string;roles:string[];icon:NavigationDestination}[]=[{id:'/operations/dashboard',key:'dashboard',roles:['operator'],icon:'operator-desk'},{id:'/operations/moderation',key:'moderation',roles:['operator'],icon:'moderation'},{id:'/business-intake',key:'intake',roles:['brand','dealer'],icon:'business-intake'}];
  const visibleEntries=entries.filter(item=>item.roles.some(role=>roles.includes(role))).map(item=>({...item,label:t(item.key),href:`/${locale}${item.id}`}));
  const active=visibleEntries.find(item=>pathname===item.id||pathname.startsWith(item.id+'/'))?.id??pathname;
  return <PageFrame><PageHeader title={t(title)} count={t(intro)} lead={t('eyebrow')}
    actions={actions?.map(({id,label,icon:Icon,busy,disabled,onSelect})=><Button key={id} type="button" busy={busy} disabled={disabled} onClick={onSelect}><Icon aria-hidden="true"/>{label}</Button>)}
    tabs={visibleEntries.length?<nav aria-label={t('eyebrow')}>{visibleEntries.map(item=><DestinationLink key={item.id} href={item.href} label={item.label} icon={item.icon} active={active===item.id} path={pathname} appearance="tab"/>)}</nav>:undefined}/><PageBody><div className="ops-page ops-content">{children}</div></PageBody></PageFrame>;
}

export function ErrorNotice({error,retry}:{error:unknown;retry?:()=>void}) {
  const {t,locale}=useCopy();
  if(error instanceof ApiError&&error.status===401)return <State title={t('signIn')} body={t('signInBody')}><ButtonLink href={`/${locale}/account`}>{t('account')}</ButtonLink></State>;
  const code=error instanceof ApiError?error.code:'unavailable';
  const denied=error instanceof ApiError && error.status===403;
  const known=['independent_review_required','intake_exists','immutable_custody','custody_unconfirmed','custody_scope_mismatch','report_limit','decision_required','idempotency_conflict','invalid_evidence','evidence_limit','evidence_exists','assignment_required','held_operator_required'];
  const correction=error instanceof ApiError&&[400,409,422,428,429].includes(error.status);
  const text=code==='stale_revision'?t('stale'):known.includes(code)?t(code):correction?t('invalid'):denied?t('deniedBody'):t('unavailableBody');
  return <div className="ops-notice" role="alert"><State kind="error" title={t(denied?'denied':correction?'correctionNeeded':'unavailable')} body={text}>{error instanceof ApiError&&error.requestId&&<bdi>{error.requestId}</bdi>}{retry&&<Button type="button" variant="outline" onClick={retry}>{t('retry')}</Button>}</State></div>;
}

export function useResource<T>(accessFingerprint:string,service:'trust'|'communications'|'service-operations',path:string,enabled=true) {
  const read=useMemo(()=>definePageRead({
    key:()=>['operations',accessFingerprint,service,path],
    ask:(signal:AbortSignal)=>operationsRequest<T>(accessFingerprint,service,path,{signal}),
    warm:'open-only',fresh:0
  })(),[accessFingerprint,service,path]);
  return useOperationRead(enabled?read:null);
}

export function useCommand() {
  const [state,setState]=useState<{pending:boolean;error?:unknown;saved?:boolean}>({pending:false});
  const active=useRef(false);
  const lifetime=useRef<AbortController|null>(null);
  if(lifetime.current===null)lifetime.current=new AbortController();
  useEffect(()=>{
    if(lifetime.current!.signal.aborted)lifetime.current=new AbortController();
    return ()=>lifetime.current?.abort();
  },[]);
  const requests=useRef(new Map<string,string>());
  const invoke=async<T,>(signature:string,callback:(key:string,signal:AbortSignal)=>Promise<T>):Promise<T|undefined>=>{
    const signal=lifetime.current!.signal;
    if(active.current||signal.aborted) return;
    active.current=true;
    let key=requests.current.get(signature);
    if(!key) {
      key=crypto.randomUUID();
      requests.current.set(signature,key);
    }
    setState({pending:true});
    try { const result=await callback(key,signal); if(signal.aborted)return; requests.current.delete(signature); setState({pending:false,saved:true}); return result; }
    catch(error) { if(!signal.aborted)setState({pending:false,error}); return undefined; }
    finally { active.current=false; }
  };
  return {...state,invoke};
}

export function LoadState({loading,error,empty,refresh}:{loading:boolean;error?:unknown;empty?:boolean;refresh:()=>void}) {
  const {t}=useCopy();
  if(loading) return <div className="ops-loading" aria-busy="true" role="status" aria-label={t('loading')}><span className="sr-only">{t('loading')}</span>{[0,1,2].map(row=><RowSkeleton key={row}/>)}</div>;
  if(error) return <ErrorNotice error={error} retry={refresh}/>;
  if(empty) return <State title={t('empty')} body={t('emptyBody')}/>;
  return null;
}

export function CommandState({pending,error,saved,successKey='saved'}:{pending:boolean;error?:unknown;saved?:boolean;successKey?:string}) {
  const {t}=useCopy();
  return <>{error&&<ErrorNotice error={error}/>}<p className="ops-status" role="status" aria-live="polite">{pending?t('pending'):saved?t(successKey):''}</p></>;
}
