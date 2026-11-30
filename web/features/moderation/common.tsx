'use client';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { LayoutDashboard, RefreshCw, ShieldCheck, Wrench } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { useSession } from '@/features/identity/session';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { ApiError } from '@/lib/api/client';
import { Button, ButtonLink, RowSkeleton, Segmented, Select, State } from '@beirut-time/ui/foundation';
import en from './en.json';
import ar from './ar.json';
import { operationsRequest } from './api';
import { freshData } from './privacy';
import { OperationsTabs } from '@/shell/foundation/operations-tabs';

export function useCopy() { const locale=useLocale(); const dictionary:Record<string,string>=locale==='ar'?ar:en; return {locale,t:(key:string)=>dictionary[key]??dictionary.unknownState}; }

/** True for marketplace staff, who review reports; everyone else only sends them. */
export function useStaff() { return (useSession()?.principal.roles??[]).includes('operator'); }

/** The page's one reload, in the header. */
export function Reload({busy,onSelect}:{busy:boolean;onSelect:()=>void}) {
  const {t}=useCopy();
  return <Button raised type="button" size="sm" variant="outline" busy={busy} onClick={onSelect}><RefreshCw aria-hidden="true"/>{t('refresh')}</Button>;
}

export function FeatureFrame({title,intro,children,actions}:{title:string;intro:string;children:ReactNode;actions?:ReactNode}) {
  const {locale,t}=useCopy();
  const pathname=usePathname().replace(/^\/(en|ar)(?=\/|$)/,'');
  const roles=useSession()?.principal.roles??[];
  const entries=[{id:'/operations/dashboard',key:'dashboard',roles:['operator'],icon:LayoutDashboard},{id:'/operations/moderation',key:'moderation',roles:['operator'],icon:ShieldCheck},{id:'/business-intake',key:'intake',roles:['brand','dealer'],icon:Wrench}];
  const operating=pathname.startsWith('/operations/')&&roles.includes('operator');
  const visibleEntries=entries.filter(item=>item.roles.some(role=>roles.includes(role))).map(item=>({...item,label:t(item.key),href:`/${locale}${item.id}`}));
  const active=visibleEntries.find(item=>pathname===item.id||pathname.startsWith(item.id+'/'))?.id??pathname;
  return <PageFrame><PageHeader title={t(title)} actions={actions}
    tabs={operating?<OperationsTabs locale={locale} path={pathname}/>:visibleEntries.length?<Segmented label={t('eyebrow')} value={active} locale={locale==='ar'?'ar':'en'} options={visibleEntries.map(({id,label,icon:Icon,href})=>({value:id,label,icon:<Icon/>,href}))}/>:undefined}/>
    <PageBody><div className="ops-content"><p className="ops-muted">{t(intro)}</p>{children}</div></PageBody></PageFrame>;
}

/** The single-choice menu every operations form uses. */
export function Choice({label,value,options,onChange,required,error}:{label:string;value:string|null;options:{value:string;label:string}[];onChange:(value:string)=>void;required?:boolean;error?:string}) {
  const {t}=useCopy();
  return <Select label={label} value={value} onValueChange={onChange} options={options} required={required} error={error}
    messages={{placeholder:t('choose'),filter:t('filter'),emptyTitle:t('noChoices'),emptyBody:t('noChoices'),close:t('close'),loading:t('loading'),errorTitle:t('unavailable'),errorBody:t('unavailableBody'),retry:t('retry')}}/>;
}

const KNOWN=['independent_review_required','intake_exists','immutable_custody','custody_unconfirmed','custody_scope_mismatch','report_limit','decision_required','idempotency_conflict','invalid_evidence','evidence_limit','evidence_exists','assignment_required'];

/** A refusal says why and who can help; only a failure that may pass offers to try again. */
export function ErrorNotice({error,retry}:{error:unknown;retry?:()=>void}) {
  const {t,locale}=useCopy();
  if(error instanceof ApiError&&error.status===401)return <State title={t('signIn')} body={t('signInBody')}><ButtonLink raised href={`/${locale}/account`}>{t('account')}</ButtonLink></State>;
  const code=error instanceof ApiError?error.code:'unavailable';
  const denied=error instanceof ApiError&&error.status===403&&!KNOWN.includes(code);
  const correction=error instanceof ApiError&&[400,409,422,428,429].includes(error.status);
  const text=code==='stale_revision'?t('stale'):KNOWN.includes(code)?t(code):correction?t('invalid'):denied?t('deniedBody'):t('unavailableBody');
  const passing=!denied&&!correction&&!KNOWN.includes(code);
  return <div className="ops-notice"><State kind="error" title={t(denied?'denied':correction||KNOWN.includes(code)?'correctionNeeded':'unavailable')} body={text}>{retry&&passing&&<Button raised type="button" variant="outline" onClick={retry}>{t('retry')}</Button>}</State></div>;
}

export function useResource<T>(accessFingerprint:string,service:'trust'|'communications'|'service-operations',path:string,enabled=true) {
  const result=useQuery<T>({
    queryKey:['operations',accessFingerprint,service,path],
    queryFn:({signal})=>operationsRequest<T>(accessFingerprint,service,path,{signal}),
    enabled,retry:false,staleTime:0,refetchOnWindowFocus:false,gcTime:0
  });
  const refetch=result.refetch;
  const refresh=useCallback(()=>{void refetch();},[refetch]);
  return {data:freshData(result),error:result.error,loading:enabled&&(result.isPending||result.isFetching),refresh};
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
      if(requests.current.size>=20)requests.current.delete(requests.current.keys().next().value!);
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
  if(loading) return <div className="ops-loading" aria-busy="true" role="status" aria-label={t('loading')}><span className="sr-only">{t('loading')}</span><RowSkeleton/><RowSkeleton/><RowSkeleton/></div>;
  if(error) return <ErrorNotice error={error} retry={refresh}/>;
  if(empty) return <State title={t('empty')} body={t('emptyBody')} headingLevel={3}/>;
  return null;
}

export function CommandState({pending,error,saved,successKey='saved'}:{pending:boolean;error?:unknown;saved?:boolean;successKey?:string}) {
  const {t}=useCopy();
  return <>{error&&<ErrorNotice error={error}/>}<p className="ops-status" role="status" aria-live="polite">{pending?t('pending'):saved?t(successKey):''}</p></>;
}
