'use client';
import { useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, Skeleton, State, StatusBadge, useMountFocus } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import type { ConsentResult, PrivateConsent } from '@contracts/contracts-eligibility/consent';
import { ApiError } from '@/lib/api/client';
import { useLocale } from '@/shell/locale-context';
import { BusinessNote } from '@/shell/business-name';
import { GuestWall } from '../pricing/shared';
import { authenticatedRequest, useSession } from '../identity/session';
import { ErrorNotice, SessionPrompt, syntheticFile } from '../identity/shared';
import { draftApi } from '../request-drafts/api';
import '../identity/rebuilt.css';
import en from './en.json';
import ar from './ar.json';
const path='/api/web/v1/eligibility/v1/consents';
const textLink='font-semibold text-primary-ink underline underline-offset-4';
type Binding={request?:string;brand?:string;revision?:string};
/** The request a consent answer is bound to, read from the buyer's own saved custom request. */
type Ask={request:string;brand:string;brandName:string;revision:number};
type Choice='agree'|'refuse'|'withdraw';
/** One answer on offer. An answer that names a saved record acts on that record, outside the ask form. */
type Action={value:Choice;label:string;primary:boolean;record?:PrivateConsent};
/** What is being sent, or what failed; `row` names the saved record it belongs to, if any. */
type Pending={choice:Choice;row?:string};
type Failed={reason:unknown;row?:string};
const tones={active:'success',refused:'neutral',withdrawal_pending:'warning',withdrawn:'neutral'} as const;
const statusBody={active:'activeBody',refused:'refusedBody',withdrawal_pending:'withdrawingBody',withdrawn:'withdrawnBody'} as const;
function useCopy() {const locale=useLocale();return {locale,t:locale==='ar'?ar:en};}
function askFrom(value:unknown,request:string):Ask|null {
  if(!value||typeof value!=='object')return null;
  const {draft,brand}=value as {draft?:{id?:unknown;status?:unknown;kind?:unknown;brand_id?:unknown;revision?:unknown};brand?:unknown};
  if(!draft||draft.id!==request||draft.status!=='draft'||draft.kind!=='customization'||typeof draft.brand_id!=='string'||!Number.isSafeInteger(draft.revision))return null;
  if(!brand||typeof brand!=='object'||(brand as {status?:unknown}).status!=='available')return null;
  const data=(brand as {data?:{id?:unknown;name?:unknown}}).data;
  if(!data||data.id!==draft.brand_id||typeof data.name!=='string'||!data.name)return null;
  return {request,brand:draft.brand_id,brandName:data.name,revision:draft.revision as number};
}
/** Every consent answer, in the ask card and in a saved record's row. */
function Choices({actions,busy,disabled,onWithdraw}:{actions:Action[];busy?:Choice;disabled:boolean;onWithdraw?:(record:PrivateConsent)=>void}) {
  const {t}=useCopy();
  return <div className="account-actions">{actions.map(({value,label,primary,record})=><Button raised key={value} type={record?'button':'submit'} name={record?undefined:'decision'} value={record?undefined:value} variant={primary?'default':'outline'} disabled={disabled} busy={busy===value} onClick={record?()=>onWithdraw?.(record):undefined}>{busy===value?t.working:label}</Button>)}</div>;
}
function Problem({reason}:{reason:unknown}) {
  const {t}=useCopy();
  const code=reason instanceof ApiError?(reason.code==='badEvidence'?'evidence_required':reason.code):'';
  const text=(t as Record<string,string>)[code];
  return text?<p className="account-feedback" role="alert">{text}</p>:<ErrorNotice error={reason}/>;
}
export default function ConsentView({binding={}}:{binding?:Binding}) {
  const session=useSession();const {t}=useCopy();
  const back=binding.request?`/consent?request=${binding.request}`:'/consent';
  return <PageFrame><PageHeader lead={t.eyebrow} title={t.title} count={t.intro}/><PageBody>
    {!session?<GuestWall next={back} purpose="consent"><Card><SessionPrompt next={back}/></Card></GuestWall>:<ConsentContent key={`${session.access_fingerprint}:${binding.request??''}`} fingerprint={session.access_fingerprint} request={binding.request}/>}
  </PageBody></PageFrame>;
}
function ConsentContent({fingerprint,request}:{fingerprint:string;request?:string}) {
  const {locale,t}=useCopy();const client=useQueryClient();
  const recordsKey=['consents',fingerprint];
  const records=useQuery({queryKey:recordsKey,queryFn:({signal})=>authenticatedRequest<{consents:PrivateConsent[]}>(path,{signal,accessFingerprint:fingerprint}),retry:false});
  const readiness=useQuery({queryKey:['consent-request',fingerprint,request],queryFn:({signal})=>draftApi.readiness(request!,signal),enabled:!!request,retry:false});
  const [pending,setPending]=useState<Pending|null>(null);const [error,setError]=useState<Failed|null>(null);
  const operation=useRef<{body:string;key:string}|null>(null);
  const withdrawals=useRef(new Map<string,string>());
  const ask=!!request&&readiness.data?askFrom(readiness.data,request):null;
  const readinessClosed=readiness.error instanceof ApiError&&readiness.error.status<500;
  const failure=(readiness.error&&!readinessClosed?readiness.error:null)??records.error;
  const current=ask?records.data?.consents.find(record=>record.request_id===ask.request&&record.request_revision===ask.revision):undefined;
  const actions:Action[]=!ask||!records.data?[]:current?(current.status==='active'?[{value:'withdraw',label:t.withdraw,primary:false}]:[]):[{value:'agree',label:t.agree,primary:true},{value:'refuse',label:t.notNow,primary:false}];
  // An answer moves focus to its status, which exists only once the saved answer has been drawn.
  // Each answer draws its status afresh under a new key, and that new status takes focus.
  const [answered,setAnswered]=useState<{target:string;turn:number}|null>(null);
  const focusAnswer=useMountFocus<HTMLParagraphElement>();
  function settled(status:string) {setAnswered(last=>({target:status,turn:(last?.turn??0)+1}));}
  const answerKey=(target:string)=>answered?.target===target?`${target}-${answered.turn}`:target;
  const answerRef=(target:string)=>answered?.target===target?focusAnswer:undefined;
  async function withdraw(record:PrivateConsent,row?:string) {
    if(pending)return;
    setPending({choice:'withdraw',row});setError(null);
    const scope=`${record.id}:${record.revision}`;
    if(!withdrawals.current.has(scope))withdrawals.current.set(scope,crypto.randomUUID());
    try{
      await authenticatedRequest<ConsentResult>(`${path}/${record.id}/withdraw`,{method:'POST',accessFingerprint:fingerprint,headers:{'Content-Type':'application/json','Idempotency-Key':withdrawals.current.get(scope)!},body:JSON.stringify({expected_revision:record.revision})});
      withdrawals.current.delete(scope);await client.invalidateQueries({queryKey:recordsKey});settled(row?`consent-${row}`:'consent-status');
    }catch(reason){setError({reason,row});}finally{setPending(null);}
  }
  async function submit(event:FormEvent<HTMLFormElement>) {
    event.preventDefault();if(pending||!ask)return;
    const submitter=(event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement|null;
    const choice=(submitter?.value??actions[0]?.value) as Choice|undefined;
    if(choice==='withdraw'){if(current)await withdraw(current);return;}
    if(choice!=='agree'&&choice!=='refuse')return;
    const form=event.currentTarget;setPending({choice});setError(null);
    try {
      let evidence:string|null=null;
      if(choice==='agree'){
        const file=new FormData(form).get('evidence');
        if(!(file instanceof File)||!file.size)throw new ApiError(422,'evidence_required','');
        evidence=await syntheticFile(file);
      }
      const body=JSON.stringify({request_id:ask.request,brand_id:ask.brand,request_revision:ask.revision,purpose:'brand-request-identity',policy_version:'demo-identity-v1',decision:choice,evidence});
      if(operation.current?.body!==body)operation.current={body,key:crypto.randomUUID()};
      await authenticatedRequest<ConsentResult>(path,{method:'POST',accessFingerprint:fingerprint,headers:{'Content-Type':'application/json','Idempotency-Key':operation.current.key},body});
      operation.current=null;form.reset();await client.invalidateQueries({queryKey:recordsKey});settled('consent-status');
    }catch(reason){
      setError({reason});
      if(reason instanceof ApiError&&reason.code==='request_binding_changed')void readiness.refetch();
    }finally{setPending(null);}
  }
  function retry() {
    if(readiness.error)void readiness.refetch();
    if(records.error)void records.refetch();
  }
  const [before,after]=t.ask.split('{brand}');
  const date=new Intl.DateTimeFormat(locale,{dateStyle:'medium',timeZone:'Asia/Beirut',numberingSystem:locale==='ar'?'arab':'latn'});
  const updated=(value:string)=>{const when=new Date(value);return Number.isNaN(when.getTime())?null:t.updatedOn.replace('{date}',date.format(when));};
  return <div className="account-grid"><div className="account-stack">
    {!request?<State title={t.noRequestTitle} body={t.noRequestBody}><Link className={textLink} href={`/${locale}/custom-requests`}>{t.openRequests}</Link></State>
    :<Card><h2>{t.askTitle}</h2>
      {readiness.isPending&&!readiness.error?<Skeleton size="card"/>:!ask?(readiness.error&&!readinessClosed?null:<><p>{t.requestUnavailable}</p><p><Link className={textLink} href={`/${locale}/custom-requests`}>{t.openRequests}</Link></p></>)
      :<>
        <p>{before}<bdi>{ask.brandName}</bdi>{after}</p>
        <BusinessNote name={ask.brandName}/>
        {current&&<p key={answerKey('consent-status')} ref={answerRef('consent-status')} id="consent-status" tabIndex={-1} role="status"><StatusBadge tone={tones[current.status]}>{t[current.status]}</StatusBadge> {t[statusBody[current.status]]}</p>}
        {!current&&records.isPending&&<Skeleton/>}
        {actions.length>0&&<form method="post" className="account-form" onSubmit={submit} aria-busy={!!pending&&!pending.row}>
          {!current&&<label className="account-file">{t.evidence}<input type="file" name="evidence" accept=".txt,text/plain" aria-describedby="consent-proof" disabled={!!pending}/><small id="consent-proof">{t.proofHint}</small></label>}
          <Choices actions={actions} busy={pending&&!pending.row?pending.choice:undefined} disabled={!!pending}/>
        </form>}
        {error&&!error.row&&<Problem reason={error.reason}/>}
      </>}
    </Card>}
    {failure&&<State kind="error" title={t.unavailableTitle} body={t.unavailable}><Button raised onClick={retry}>{t.retry}</Button></State>}
    {!records.error&&<Card><h2>{t.saved}</h2>{records.isPending?<Skeleton/>:!records.data?.consents.length?<p>{t.empty}</p>
      :<ul className="consent-records" aria-label={t.saved}>{records.data.consents.map(record=><li key={record.id} className="consent-record">
        <p key={answerKey(`consent-${record.id}`)} ref={answerRef(`consent-${record.id}`)} id={`consent-${record.id}`} tabIndex={-1}><StatusBadge tone={tones[record.status]}>{t[record.status]}</StatusBadge></p>
        {updated(record.updated_at)&&<p>{updated(record.updated_at)}</p>}
        <p><Link className={textLink} href={`/${locale}/consent?request=${encodeURIComponent(record.request_id)}`}>{t.openRequest}</Link></p>
        {record.status==='active'&&record.id!==current?.id&&<Choices actions={[{value:'withdraw',label:t.withdraw,primary:false,record}]} busy={pending?.row===record.id?'withdraw':undefined} disabled={!!pending} onWithdraw={chosen=>void withdraw(chosen,chosen.id)}/>}
        {error?.row===record.id&&<Problem reason={error.reason}/>}
      </li>)}</ul>}</Card>}
  </div><aside className="account-stack"><Card><p>{t.privacy}</p><p>{t.scope}</p></Card><p className="identity-demo">{t.withdrawInfo}</p></aside></div>;
}
