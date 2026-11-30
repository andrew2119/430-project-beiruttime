'use client';
import { useEffect, useState } from 'react';
import { refreshSession, signInHref, useSession } from '@/features/identity/session';
import { ApiError } from '@/lib/api/client';
import { ButtonLink, State } from '@beirut-time/ui/foundation';
import ModerationScreen, { type ReportTarget } from './moderation-screen';
import DashboardScreen from './dashboard-screen';
import IntakeScreen from './intake-screen';
import { ErrorNotice, FeatureFrame, LoadState, useCopy } from './common';

export default function OperationsBoundary({screen,initialCase,queueId,target}:{screen:'moderation'|'dashboard'|'intake';initialCase?:string;queueId?:string;target?:ReportTarget}) {
  const session=useSession();
  const {locale,t}=useCopy();
  const [state,setState]=useState<{loading:boolean;error?:unknown}>({loading:true});
  const [retry,setRetry]=useState(0);
  // The first account read keeps the waiting frame's key, so the page is not built twice; another account starts afresh.
  const [first,setFirst]=useState<string|null>(null);
  const scope=session?.access_fingerprint??null;
  if(scope!==null&&first===null)setFirst(scope);
  const key=scope===null||scope===(first??scope)?'frame':scope;
  useEffect(()=>{
    if(session)return;
    let current=true;
    refreshSession().then(value=>{if(current)setState(value?{loading:false}:{loading:false,error:new ApiError(401,'unauthorized','')});},error=>{if(current)setState({loading:false,error});});
    return ()=>{current=false;};
  },[retry,session]);
  if(session&&screen==='intake')return <IntakeScreen key={session.access_fingerprint} token={session.access_fingerprint} organizations={session.principal.organizations}
    writers={session.principal.organization_grants?.filter(grant=>grant.permissions.some(permission=>permission==='business.jobs.write'||permission==='intake.write')).map(grant=>grant.organization_id)}/>;
  const next=screen==='intake'?'/business-intake':screen==='moderation'&&initialCase?`/operations/moderation?case=${encodeURIComponent(initialCase)}`:screen==='moderation'&&target?`/operations/moderation?target_kind=${target.kind}&target_id=${encodeURIComponent(target.id)}`:queueId?`/operations/dashboard/queues/${queueId}`:`/operations/${screen}`;
  const unauthorized=state.error instanceof ApiError&&state.error.status===401;
  const waiting=session?undefined:state.loading?<LoadState loading refresh={()=>{}}/>:unauthorized?<State title={t('signIn')} body={t('signInBody')}><ButtonLink raised href={signInHref(next,locale)}>{t('account')}</ButtonLink></State>:<ErrorNotice error={state.error} retry={()=>{setState({loading:true});setRetry(value=>value+1);}}/>;
  if(screen==='moderation')return <ModerationScreen key={key} token={scope} initialCase={initialCase} target={target} pending={waiting}/>;
  if(screen==='dashboard')return <DashboardScreen key={key} token={scope} queueId={queueId} pending={waiting}/>;
  return <FeatureFrame title="intake" intro="intakeIntro">{waiting}</FeatureFrame>;
}
