'use client';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { authenticatedRequest, useSession } from '@/features/identity/session';
import { Badge, Button, ButtonLink, Card, Checkbox, Input, State, Textarea, Figure, Verbatim, formatNumber } from '@beirut-time/ui/foundation';
import { ApiError } from '@/lib/api/client';
import { normalizeDigits } from '@beirut-time/i18n';
import type { RepairQuotePage } from '@contracts/contracts-pricing/repair-quotes';
import type { AssessedQuote, Amounts, QuoteContext } from '@contracts/contracts-pricing/quotes/assessed';
import { repairMinor } from './input';
import { retainCommand } from './pending';
import { money } from '../pricing/money';
import { selectedAmounts } from '../pricing/assessed-amounts';
import { lineLabel } from '../pricing/builtin-line';
import { quoteDecision, savedLine, stableOperation, unconfirmedWrite } from '../pricing/quote-commands';
import { ChosenCustomers, QuoteDesk, QuoteGate, QuoteLoading, QuoteRefresh, QuoteScope, QuoteFailure, SamplePolicy, fill, returnPath, useQuoteCopy, useQuoteScope, quoteBase, post, expiry } from '../pricing/quote-shared';

type Kind='repair';
const jobPath='/api/web/v1/orders/v1/work-authority/jobs/from-quote';
type ReviewDraft={selected:string[];assessmentAccepted:boolean;returnAccepted:boolean;consent:boolean};
type PendingIssue={body:unknown;key:string;error?:unknown};
type PendingDecision={action:'accept'|'decline';body:ReturnType<typeof quoteDecision>;key:string;error?:unknown;resolved?:boolean};
const tone=(state:string)=>state==='accepted'?'success':state==='issued'?'neutral':'warning';
export function AmountReview({amounts,currency,policyRevision=2}:{amounts:Amounts;currency:'USD'|'LBP';policyRevision?:number}){
 const {locale,t}=useQuoteCopy();return <dl className="l14-fees">{([['parts_minor',t.parts],['labor_minor',t.labor],['assessment_fee_minor',t.assessment],['platform_fee_minor',policyRevision===2?t.businessFee:t.platformFee],['payable_minor',t.total],['seller_net_minor',policyRevision===2?t.businessNet:t.net]] as const).map(([field,label])=><div key={field} className={field==='payable_minor'?'l14-total':undefined}><dt>{label}</dt><dd><Figure>{money(amounts[field],currency,locale)}</Figure></dd></div>)}</dl>;
}
/** An accepted price opens its care job. Asking again answers the job that is already open. */
export function AgreedJob({quoteId,cacheKey}:{quoteId:string;cacheKey:string}){
 const {locale,t}=useQuoteCopy();
 const job=useQuery({queryKey:['l14',cacheKey,'job'],staleTime:Infinity,refetchOnMount:'always',queryFn:({signal})=>authenticatedRequest<{order_id:string;state?:string}>(jobPath,{...post({quote_id:quoteId},`repair-job.${quoteId}`),signal})});
 if(job.data)return <div className="l14-stack"><p className="bt-text" role="status">{job.data.state==='expired_released'?t.jobLapsed:job.data.state==='expired_fenced'?t.jobPaymentReview:t.jobOpen}</p><div className="l14-actions"><ButtonLink raised href={`/${locale}/care/jobs`}>{t.seeJobs}</ButtonLink></div></div>;
 const refusal=job.error instanceof ApiError?job.error.code:undefined;
 if(job.isError&&!job.isFetching&&refusal==='job_already_open')return <div className="l14-stack"><p className="bt-text" role="status">{t.jobAlreadyOpen}</p><div className="l14-actions"><ButtonLink raised href={`/${locale}/care/jobs`}>{t.seeJobs}</ButtonLink></div></div>;
 if(job.isError&&!job.isFetching)return <div className="l14-stack"><p className="bt-text" role="alert">{refusal==='pricing_denied'?t.jobStale:t.jobFailed}</p><div className="l14-actions"><Button raised onClick={()=>void job.refetch()}>{t.retry}</Button></div></div>;
 return <p className="bt-text" role="status">{t.jobOpening}</p>;
}
export function Review({quote,personal,suffix,onSaved,pending,drafts,draftId}:{quote:AssessedQuote;personal:boolean;suffix:string;onSaved:()=>void;pending:Map<string,PendingDecision>;drafts:Map<string,ReviewDraft>;draftId:string}){
 const retained=pending.get(quote.id);
 const {locale,t}=useQuoteCopy(),keys=useRef(new Map<string,string>());
 const [draft,setDraft]=useState(()=>retainCommand(drafts,draftId,()=>({
  selected:retained?.body.selected_line_ids??quote.decision?.selected_line_ids??quote.lines.filter(line=>line.mandatory).map(line=>line.id),
  assessmentAccepted:retained?.body.accept_assessment_fee??quote.decision?.accepted_fee_lines?.assessment??false,
  returnAccepted:retained?.body.accept_return_fee??quote.decision?.accepted_fee_lines?.return_transport??false,consent:false,
 })));
 const {assessmentAccepted,returnAccepted,consent}=draft;
 const selected=quote.decision?quote.decision.selected_line_ids:draft.selected;
 const updateDraft=(change:Partial<ReviewDraft>)=>{const next={...drafts.get(draftId)!,...change};drafts.set(draftId,next);setDraft(next);};
 const setConsent=(value:boolean)=>updateDraft({consent:value});
 const setSelected=(change:(current:string[])=>string[])=>updateDraft({selected:change(drafts.get(draftId)!.selected)});
 const setAssessmentAccepted=(value:boolean)=>updateDraft({assessmentAccepted:value});
 const setReturnAccepted=(value:boolean)=>updateDraft({returnAccepted:value});
 const uncertain=!!retained&&!retained.resolved;
 const [expired,setExpired]=useState(()=>Date.now()>=Date.parse(quote.expires_at));
 useEffect(()=>{const timer=setTimeout(()=>setExpired(true),Math.max(0,Date.parse(quote.expires_at)-Date.now()));return()=>clearTimeout(timer);},[quote.expires_at]);
 const totals=selectedAmounts(quote,selected),canDecide=personal&&quote.policy.revision===2&&quote.state==='issued'&&!expired;
 const save=useMutation({mutationFn:async(action:'accept'|'decline')=>{
  const body=quoteDecision(quote,action,selected,assessmentAccepted,returnAccepted);
  if(pending.get(quote.id)?.resolved)pending.delete(quote.id);
  const command=retainCommand(pending,quote.id,()=>({action,body,key:stableOperation(keys.current,[action,body])}));
  return authenticatedRequest(`${quoteBase}/${quote.kind}-quotes/${quote.id}/${command.action}${suffix}`,post(command.body,command.key));
 },onSuccess:()=>{pending.delete(quote.id);setConsent(false);onSaved();},onError:error=>{const unresolved=unconfirmedWrite(error);const command=pending.get(quote.id);if(command){command.error=error;command.resolved=!unresolved;}onSaved();}});
 const canDecline=personal&&quote.policy.revision===2&&(quote.state==='issued'||quote.state==='expired_return_held');
 const status=expired&&quote.state==='issued'?'expired_return_held':quote.state;
 const declined=quote.decision?.state==='declined_return_held';
 const locked=save.isPending||uncertain;
 return <Card className="l14-stack">
  <div className="l14-row"><h2 className="bt-heading">{quote.kind==='brand'?t.brandQuotes:t.repairQuotes}</h2><Badge tone={tone(status)}>{status==='expired_return_held'?t.repairExpired:t[status]}</Badge></div>
  <p className="bt-text l14-terms"><bdi>{quote.diagnosis}</bdi></p>
  <ul className="l14-lines">{quote.lines.map(line=><li className="l14-line" key={line.id}>
   <Checkbox label={`${lineLabel(t,line)} · ${line.mandatory?t.mandatory:t.optional}`} checked={selected.includes(line.id)} disabled={!canDecide||line.mandatory||locked} onCheckedChange={checked=>{setConsent(false);setSelected(current=>checked?[...current,line.id]:current.filter(id=>id!==line.id));}}/>
   <div className="l14-row"><span className="l14-copy">{line.kind==='part'?t.parts:t.labor}</span><Figure>{money(line.amount_minor,quote.currency,locale)}</Figure></div>
   {line.part_reference&&<p className="l14-copy"><Verbatim>{line.part_reference}</Verbatim></p>}
  </li>)}</ul>
  {declined?<div className="l14-stack">
   <p className="bt-text">{t.acknowledgedFees}</p>
   <p className="bt-text">{t.assessment}: <Figure>{money(quote.decision?.accepted_fee_lines?.assessment?quote.assessment_fee_minor:0,quote.currency,locale)}</Figure></p>
   <p className="bt-text">{t.returnFee}: <Figure>{money(quote.decision?.accepted_fee_lines?.return_transport?quote.return_fee_minor:0,quote.currency,locale)}</Figure></p>
   <p className="l14-copy">{t.assessment}: <Figure>{money(quote.assessment_fee_minor,quote.currency,locale)}</Figure></p>
  </div>:<AmountReview amounts={quote.decision?.amounts&&status==='accepted'?quote.decision.amounts:totals} currency={quote.currency} policyRevision={quote.policy.revision}/>}
  <p className="bt-text">{t.disclosedReturn}: <Figure>{money(quote.return_fee_minor,quote.currency,locale)}</Figure></p>
  <h3 className="bt-heading">{t.warranty}</h3><p className="bt-text l14-terms"><bdi>{quote.warranty_terms}</bdi></p>
  <h3 className="bt-heading">{t.modifications}</h3><p className="bt-text l14-terms"><bdi>{quote.modification_terms}</bdi></p>
  <p className="bt-text">{t.indicative}: <Figure>{money(quote.indicative_min_minor,quote.currency,locale)} - {money(quote.indicative_max_minor,quote.currency,locale)}</Figure></p>
  <p className="bt-text l14-terms"><bdi>{quote.indicative_basis}</bdi></p>
  <p className="bt-text">{t.days}: <Figure>{formatNumber(quote.lead_time_days,locale)}</Figure></p>
  {status==='accepted'?<p className="l14-copy">{t.frozenEconomics}</p>:<p className="l14-copy">{t.expires}: <bdi>{expiry(quote.expires_at,locale)}</bdi></p>}
  <p className="l14-copy">{quote.policy.revision===2?t.jobFeeTerms:t.legacyReadonly}</p>
  {personal&&status==='accepted'&&quote.policy.revision===2&&<AgreedJob quoteId={quote.id} cacheKey={draftId}/>}
  <p className="l14-copy">{t.handback}</p>
  <div className="l14-actions"><ButtonLink raised variant="ghost" href={`/${locale}/inbox`}>{t.contactSupport}</ButtonLink></div>
  {canDecide&&<>
   {quote.assessment_fee_minor>0&&<Checkbox label={t.acceptAssessmentFee} disabled={locked} checked={assessmentAccepted} onCheckedChange={checked=>{setAssessmentAccepted(checked);setConsent(false);}}/>}
   {quote.return_fee_minor>0&&<Checkbox label={t.acceptReturnFee} disabled={locked} checked={returnAccepted} onCheckedChange={checked=>{setReturnAccepted(checked);setConsent(false);}}/>}
   <Checkbox label={t.termsConsent} disabled={locked} checked={consent} onCheckedChange={setConsent}/>
  </>}
  {(canDecide||canDecline)&&<div className="l14-actions">
   {canDecide&&<Button raised busy={save.isPending} disabled={!consent||!selected.length||(quote.assessment_fee_minor>0&&!assessmentAccepted)||uncertain} onClick={()=>save.mutate('accept')}>{t.accept}</Button>}
   {canDecline&&<Button raised variant="outline" disabled={locked} onClick={()=>save.mutate('decline')}>{t.decline}</Button>}
  </div>}
  <QuoteFailure write error={save.error??retained?.error??(uncertain?true:null)} retry={uncertain?()=>{const command=pending.get(quote.id);if(command)save.mutate(command.action);}:onSaved}/>
 </Card>;
}
export function Issue({kind,contextQuery,suffix,onSaved,commands,commandId}:{kind:Kind;contextQuery:string;suffix:string;onSaved:()=>void;commands:Map<string,PendingIssue>;commandId:string}){
 const retained=commands.get(commandId);
 const [uncertain,setUncertain]=useState(!!retained);
 const {t}=useQuoteCopy(),[fields,setFields]=useState<Record<string,string>>({assessment:'0',returnFee:'0',lead:'0',min:'0',max:'0',warranty:'',modifications:'',basis:''}),keys=useRef(new Map<string,string>());
 const context=useQuery({queryKey:['l14',kind,'context',contextQuery,suffix],queryFn:({signal})=>authenticatedRequest<QuoteContext>(`${quoteBase}/${kind}-quotes/context?${contextQuery}${suffix?'&'+suffix.slice(1):''}`,{signal})});
 const save=useMutation({mutationFn:async()=>{
  const original=commands.get(commandId);
  if(original)return authenticatedRequest(`${quoteBase}/${kind}-quotes${suffix}`,post(original.body,original.key));
  const c=context.data!;const lead=Number(normalizeDigits(fields.lead));
  if(!Number.isInteger(lead)||lead<0||lead>730)throw new Error('invalidFields');
  const body={source_id:c.source_id,source_revision:c.source_revision,assessment_id:c.assessment_id,assessment_revision:c.assessment_revision,currency:c.currency,lines:c.lines.map(line=>({...line,amount_minor:repairMinor(fields[line.id]??'')})),assessment_fee_minor:repairMinor(fields.assessment),return_fee_minor:repairMinor(fields.returnFee),warranty_terms:fields.warranty,modification_terms:fields.modifications,indicative_min_minor:repairMinor(fields.min),indicative_max_minor:repairMinor(fields.max),indicative_basis:fields.basis,lead_time_days:lead,schedule_id:'usd-job-v2'};
  // Locale changes preserve both the typed fields and the original operation.
  const command=retainCommand(commands,commandId,()=>({body,key:stableOperation(keys.current,body)}));
  return authenticatedRequest(`${quoteBase}/${kind}-quotes${suffix}`,post(command.body,command.key));
 },onSuccess:()=>{commands.delete(commandId);setUncertain(false);onSaved();},onError:error=>{const unresolved=unconfirmedWrite(error);const command=commands.get(commandId);if(!unresolved)commands.delete(commandId);else if(command)command.error=error;setUncertain(unresolved);}});
 const set=(id:string)=>(value:string)=>setFields(current=>({...current,[id]:value}));
 const amount=(id:string,label:string)=><Input key={id} name={`quote-${id}`} label={label} required inputMode="decimal" autoComplete="off" value={fields[id]??''} onValueChange={set(id)}/>;
 const terms=(id:string,label:string)=><Textarea key={id} name={`quote-${id}`} label={label} required value={fields[id]??''} onValueChange={set(id)}/>;
 if(context.error instanceof ApiError&&[401,403].includes(context.error.status))return <QuoteFailure error={context.error} retry={()=>void context.refetch()}/>;
 return <Card className="l14-stack"><h2 className="bt-heading">{t.issue}</h2>
  {context.isPending?<QuoteLoading/>:context.data&&<form className="l14-form" onSubmit={event=>{event.preventDefault();save.mutate();}}><fieldset disabled={save.isPending||uncertain} className="l14-fieldset">
   <p className="bt-text l14-terms"><bdi>{context.data.diagnosis}</bdi></p>
   <p className="l14-copy">{t.usdAmount} · {t.validFor}</p>
   {context.data.lines.map(line=>amount(line.id,lineLabel(t,line)))}
   <div className="l14-pair">{amount('assessment',t.assessment)}{amount('returnFee',t.returnFee)}{amount('min',`${t.indicative} · ${t.minimum}`)}{amount('max',`${t.indicative} · ${t.maximum}`)}<Input name="quote-lead" label={t.days} required inputMode="numeric" autoComplete="off" value={fields.lead??''} onValueChange={set('lead')}/></div>
   {terms('warranty',t.warranty)}{terms('modifications',t.modifications)}{terms('basis',t.indicative)}
   <div className="l14-actions"><Button raised type="submit" busy={save.isPending}>{t.issue}</Button>{save.isSuccess&&<Button raised variant="outline" onClick={()=>{keys.current.clear();save.reset();}}>{t.freshPreview}</Button>}</div>
  </fieldset></form>}
  {save.isSuccess&&<p className="bt-text" role="status">{savedLine(t,save.data)}</p>}
  <QuoteFailure write={uncertain||!context.error} error={uncertain?save.error||retained?.error||true:context.error||save.error} retry={uncertain?()=>save.mutate():()=>void context.refetch()}/>
 </Card>;
}
function Workspace({kind,contextQuery}:{kind:Kind;contextQuery?:string}){
 const {scope,organization,setOrganization,suffix}=useQuoteScope(),{t,locale}=useQuoteCopy(),cache=useQueryClient(),[page,setPage]=useState(1);
 const [drafts]=useState(()=>new Map<string,ReviewDraft>());
 const [pending]=useState(()=>new Map<string,PendingDecision>());
 const [issues]=useState(()=>new Map<string,PendingIssue>());
 const [,setDecisionVersion]=useState(0);
 const rows=useQuery({queryKey:['l14',scope,kind,page],queryFn:({signal})=>authenticatedRequest<RepairQuotePage>(`${quoteBase}/${kind}-quotes${suffix}${suffix?'&':'?'}page=${page}`,{signal})});
 const refresh=()=>void cache.invalidateQueries({queryKey:['l14',scope,kind]});
 const decisionSaved=()=>{setDecisionVersion(value=>value+1);refresh();};
 if(rows.error instanceof ApiError&&(rows.error.status===401||(rows.error.status===403&&!(organization&&contextQuery))))return <QuoteFailure error={rows.error} retry={refresh}/>;
 const denied=rows.error instanceof ApiError&&rows.error.status===403;
 const pages=rows.data?Math.max(1,Math.ceil(rows.data.total/rows.data.page_size)):1,label=fill(t.page,{page:String(page),pages:String(pages)});
 // A business view has its own section for customers who chose it, so it never shows the buyer's empty list.
 const empty=organization?null:<State title={t.empty} body={t.emptyBody}><ButtonLink raised href={`/${locale}/services`}>{t.emptyRepairAction}</ButtonLink></State>;
 return <>
  <QuoteScope value={organization} onChange={value=>{setOrganization(value);setPage(1);}}/>
  <SamplePolicy/>
  {organization&&contextQuery&&<Issue key={`${scope}:${contextQuery}`} commands={issues} commandId={`${scope}:${contextQuery}`} kind={kind} contextQuery={contextQuery} suffix={suffix} onSaved={refresh}/>}
  <QuoteFailure error={rows.error} retry={refresh}/>
  {organization&&rows.data&&!denied&&<ChosenCustomers organization={organization} jobs/>}
  {!denied&&!!rows.data?.items.length&&<div className="l14-actions"><QuoteRefresh busy={rows.isFetching} onRefresh={()=>void cache.invalidateQueries({queryKey:['l14']})}/></div>}
  {rows.isPending?<QuoteLoading/>:denied||rows.isError&&!rows.data?null:rows.data?.items.length===0?empty:<div className="l14-grid">{rows.data?.items.map(quote=><Review key={`${scope}:${quote.id}:${quote.revision}`} pending={pending} drafts={drafts} draftId={`${scope}:${quote.id}:${quote.revision}`} quote={quote} personal={!organization} suffix={suffix} onSaved={decisionSaved}/>)}</div>}
  {!denied&&rows.data&&rows.data.total>0&&<nav aria-label={label} className="l14-row"><Button raised variant="outline" disabled={page<=1||rows.isFetching} onClick={()=>setPage(value=>value-1)}>{t.previous}</Button><span className="l14-copy" aria-live="polite">{label}</span><Button raised variant="outline" disabled={page>=pages||rows.isFetching} onClick={()=>setPage(value=>value+1)}>{t.next}</Button></nav>}
 </>;
}
export default function RepairPage({contextQuery}:{contextQuery?:string}){const kind='repair';const session=useSession();return <QuoteDesk kind={`${kind}-quotes`}><QuoteGate next={returnPath(`/${kind}-quotes`,contextQuery??'')}>{session&&<Workspace key={session.access_fingerprint} kind={kind} contextQuery={contextQuery}/>}</QuoteGate></QuoteDesk>;}
