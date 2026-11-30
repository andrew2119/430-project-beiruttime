'use client';
import { useRef, useState } from 'react';
import { AnimatedList, Button, Card, State, StatusBadge, Textarea, formatMoney, formatNumber } from '@beirut-time/ui/foundation';
import { authenticatedRequest } from '@/features/identity/session';
import { useAccessContext } from '@/shell/access-context';
import { useLocale } from '@/shell/locale-context';
import { ApiError } from '@/lib/api/client';
import { usePageRead } from '@/lib/page-speed/read';
import type { BrandRequest } from '@contracts/contracts-catalog/request-drafts/v2';
import { decisionRead, readinessRead, requestsRead, scoped, type Decision } from './read';
import { dimensions, RuleEditor } from './rules';
import References from './references';
import en from './en.json';
import ar from './ar.json';

function label(value:unknown,locale:'en'|'ar'){if(typeof value==='string')return value;if(value&&typeof value==='object'&&locale in value&&typeof (value as Record<string,unknown>)[locale]==='string')return String((value as Record<string,unknown>)[locale]);return '-';}
/** One card per request, at its highest revision. */
function newest(items:readonly BrandRequest[]){
 const byId=new Map<string,BrandRequest>();
 for(const item of items)if((byId.get(item.id)?.revision??0)<item.revision)byId.set(item.id,item);
 return [...byId.values()];
}
export function Requests({organization,brand}:{organization:string;brand:string}){
 const locale=useLocale(),t=locale==='ar'?ar:en,access=useAccessContext();
 const[cursor,setCursor]=useState<string|null>(null),[earlier,setEarlier]=useState<BrandRequest[]>([]);
 const page=usePageRead(access.fingerprint?requestsRead(access.fingerprint,organization,cursor):null);
 const items=newest([...earlier,...(page.data?.items??[])]);
 const next=page.data?.next_cursor;
 const refresh=()=>{if(cursor===null)void page.refetch();else{setCursor(null);setEarlier([]);}};
 if(!items.length){
  if(page.data)return <State title={t.empty} body={t.emptyBody.replace('{brand}',()=>brand)}><Button raised onClick={refresh}>{t.reload}</Button></State>;
  if(page.isPending)return <State kind="loading" title={t.requestsTab} body={t.loading}/>;
  return <State kind="error" title={t.requestsTab} body={page.error instanceof ApiError&&page.error.status===403?t.denied:t.error}><Button raised onClick={refresh}>{t.reload}</Button></State>;
 }
 return <>
  <section aria-label={t.title}><AnimatedList scopeKey={`${access.fingerprint}:${organization}`} className="bd-grid" items={items} getKey={request=>request.id}>{request=><DecisionCard key={`${request.id}:${request.revision}`} request={request} organization={organization}/>}</AnimatedList></section>
  {!page.data&&page.isPending&&<p className="bt-text" role="status">{t.loading}</p>}
  {page.error&&<p className="bt-text" role="alert">{t.error}</p>}
  {next?<div className="bd-actions"><Button raised variant="outline" disabled={page.isFetching} onClick={()=>{setEarlier(items);setCursor(next);}}>{t.moreRequests}</Button></div>
   :!page.data&&page.error&&<div className="bd-actions"><Button raised variant="outline" disabled={page.isFetching} onClick={()=>void page.refetch()}>{t.reload}</Button></div>}
 </>;
}
function DecisionCard({request,organization}:{request:BrandRequest;organization:string}){
 const locale=useLocale(),t=locale==='ar'?ar:en,access=useAccessContext(),fingerprint=access.fingerprint;
 const[reason,setReason]=useState(''),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState<unknown>(null);
 const operation=useRef<{key:string;body:Record<string,unknown>}|null>(null);
 const current=usePageRead(fingerprint?decisionRead(fingerprint,organization,request.id,request.revision):null);
 const ready=usePageRead(fingerprint?readinessRead(fingerprint,organization,request.id,request.revision):null);
 const readyBindings=!ready.error&&!ready.isFetching&&ready.data?.status==='available'?ready.data.bindings:null;
 const status=current.error?'unavailable':current.data?.status??(current.isPending?'loading':'unavailable'),frozen=!!current.error||current.isFetching||!current.data||status==='pending'||status==='approved'||status==='rejected';
 const refresh=()=>{void current.refetch();void ready.refetch();};
 async function decide(decision:'approve'|'reject'){
  if(!readyBindings&&!operation.current)return;setBusy(true);setError(null);
  operation.current??={key:crypto.randomUUID(),body:{expected_revision:request.revision,decision,reason,...Object.fromEntries(Object.entries(readyBindings!).filter(([key])=>['assessment_id','assessment_revision','quote_id','quote_revision','grant_id','grant_revision'].includes(key)))}};
  setUncertain(true);
  try{const op=operation.current;await authenticatedRequest<Decision>(scoped(`/customization-requests/${request.id}/decisions`,organization),{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':op.key},body:JSON.stringify(op.body),accessFingerprint:fingerprint??undefined});operation.current=null;setUncertain(false);}
  catch(e){setError(e);if(e instanceof ApiError&&e.status<500){operation.current=null;setUncertain(false);}}
  finally{setBusy(false);refresh();}
 }
 async function resume(){if(!current.data?.id)return;setBusy(true);setError(null);try{await authenticatedRequest(scoped(`/brand-decision-operations/${current.data.id}/resume`,organization),{method:'POST',accessFingerprint:fingerprint??undefined});operation.current=null;setUncertain(false);}catch(e){setError(e);}finally{setBusy(false);void current.refetch();}}
 if(current.error instanceof ApiError&&current.error.status===403)return <Card className="bd-card"><h2 className="bt-heading">{t.request}</h2><p className="bt-text" role="alert">{t.denied}</p><div className="bd-actions"><Button raised variant="outline" onClick={()=>void current.refetch()}>{t.reload}</Button></div></Card>;
 const undecidable=busy||frozen||uncertain||reason.trim().length<3||!readyBindings;
 return <Card className="bd-card"><h2 className="bt-heading">{t.request} <bdi>{request.id.slice(0,8)}</bdi> · {t.revision} {formatNumber(request.revision,locale)}</h2>
  <StatusBadge tone={status==='approved'?'success':status==='pending'?'warning':'neutral'}>{status==='denied'?t.deniedStatus:status==='loading'?t.loading:status==='unavailable'?t.error:t[status]}</StatusBadge>
  <dl className="bd-scope" aria-label={t.scope}>{dimensions.map(dimension=><div key={dimension}><dt>{t[dimension]}</dt><dd>{label(request.configuration.selections[dimension].definition.label??request.configuration.selections[dimension].definition['label_'+locale],locale)} · <bdi>{request.configuration.selections[dimension].option_revision}</bdi></dd></div>)}{request.configuration.engraving&&<div><dt>{t.engraving}</dt><dd className="bd-engraving"><bdi>{request.configuration.engraving.text}</bdi></dd></div>}</dl>
  <p className="bt-text">{request.scope_intent}</p><p className="bt-text">{request.notes}</p>
  <References requestId={request.id} ids={request.configuration.reference_ids} organization={organization}/>
  <section className="bd-form"><h3 className="bt-heading">{t.readiness}</h3><p className="bt-text">{readyBindings?t.ready:ready.data?.status==='unavailable'?t.prerequisitesUnavailable:t.notReady}</p><p className="bt-text">{t.simulation}</p>{readyBindings&&<bdi>{formatMoney(readyBindings.amount_minor,readyBindings.currency,locale)}</bdi>}</section>
  <Textarea name="decision_reason" label={t.reason} value={reason} disabled={busy||frozen||uncertain} onValueChange={value=>setReason(value.slice(0,1000))}/>
  <div className="bd-actions"><Button raised disabled={undecidable} onClick={()=>void decide('approve')}>{t.approve}</Button><Button raised variant="outline" disabled={undecidable} onClick={()=>void decide('reject')}>{t.reject}</Button>{uncertain&&status==='not_decided'&&<Button raised disabled={busy} onClick={()=>void decide(operation.current!.body.decision as 'approve'|'reject')}>{t.reconcile}</Button>}{status==='pending'&&<Button raised disabled={busy} onClick={()=>void resume()}>{t.reconcile}</Button>}<Button raised variant="outline" onClick={refresh}>{t.reload}</Button></div>
  {(!!error||!!current.error)&&<p className="bt-text" role="alert">{error instanceof ApiError&&error.status===403?t.denied:t.error}</p>}
  <RuleEditor request={request} organization={organization}/>
 </Card>;
}
