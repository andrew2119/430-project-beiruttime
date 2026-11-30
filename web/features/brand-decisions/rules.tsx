'use client';
import { useRef, useState } from 'react';
import { AnimatedList, Button, Card, Checkbox, Select, Skeleton, State, StatusBadge, Textarea } from '@beirut-time/ui/foundation';
import { authenticatedRequest } from '@/features/identity/session';
import { selectMessages } from '@/features/service-directory/select-messages';
import { useAccessContext } from '@/shell/access-context';
import { useLocale } from '@/shell/locale-context';
import { ApiError } from '@/lib/api/client';
import { usePageRead } from '@/lib/page-speed/read';
import type { BrandRequest, Dimension } from '@contracts/contracts-catalog/request-drafts/v2';
import type { Option } from '@contracts/contracts-catalog/options';
import type { Movement } from '@contracts/contracts-service/directory';
import { movementChoicesRead, optionCatalogRead, ruleStatuses, rulesRead, scoped, type Rule, type RuleBody, type RuleStatus } from './read';
import en from './en.json';
import ar from './ar.json';
import { retryFailed } from '@/lib/retry';

export const dimensions:Dimension[]=['color','material','dial','sophistication','movement'];
/** The option kinds a rule takes from the brand's own catalogue; the movement comes from its movement list. */
const offered=['color','material','dial','sophistication'] as const;
type Combination=Pick<RuleBody,'base_model'|'caliber'|'mounting'|'option_ids'>;

type Mounting=Combination['mounting'];
/** Catalog compares a fitting exactly, the order of its functions included. */
const asStored=(value:Mounting)=>JSON.stringify([value.case,value.dial,value.hands,value.functions]);
const inAnyOrder=(value:Mounting)=>asStored({...value,functions:[...value.functions].sort()});
/** The rule already published for exactly this combination, so publishing again revises it. */
export function findRule(rules:readonly Rule[]|undefined,wanted:Combination,fitting:(value:Mounting)=>string=asStored){
 return rules?.find(rule=>rule.base_model===wanted.base_model&&rule.caliber===wanted.caliber&&fitting(rule.mounting)===fitting(wanted.mounting)&&rule.option_ids.length===5&&wanted.option_ids.every(id=>rule.option_ids.includes(id)));
}
/** The standalone form has no function order of its own: it also revises a rule stored in another order, and keeps that order. */
export function publishedRule(rules:readonly Rule[]|undefined,wanted:Combination){
 const rule=findRule(rules,wanted)??findRule(rules,wanted,inAnyOrder);
 return rule&&{id:rule.id,revision:rule.revision,mounting:rule.mounting};
}
/** An uncertain write keeps its identifier and body until the server answers it, so a retry cannot publish twice. */
function useRuleWrite(organization:string,onSaved:()=>void){
 const access=useAccessContext();
 const[busy,setBusy]=useState(false),[saved,setSaved]=useState(false),[failed,setFailed]=useState(false),[uncertain,setUncertain]=useState(false);
 const pending=useRef<{id:string;body:RuleBody}|null>(null);
 async function publish(next:()=>{id:string;body:RuleBody}){
  pending.current??=next();
  setBusy(true);setFailed(false);setSaved(false);setUncertain(true);
  try{
   const command=pending.current;
   await authenticatedRequest(scoped(`/brands/${organization}/compatibility/${command.id}`,organization),{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(command.body),accessFingerprint:access.fingerprint??undefined});
   pending.current=null;setUncertain(false);setSaved(true);onSaved();
  }catch(e){setFailed(true);if(e instanceof ApiError&&e.status<500){pending.current=null;setUncertain(false);}}
  finally{setBusy(false);}
 }
 return {busy,saved,failed,uncertain,publish,edited:()=>setSaved(false)};
}
type Write=ReturnType<typeof useRuleWrite>;
/** The outcome and its reason, then the one publishing action and its honest answer. */
function Outcome({id,write,status,onStatus,reason,onReason,ready,loading,unread,fetching,onPublish,onReload}:{id:string;write:Write;status:RuleStatus;onStatus:(value:RuleStatus)=>void;reason:string;onReason:(value:string)=>void;ready:boolean;loading:boolean;unread:boolean;fetching:boolean;onPublish:()=>void;onReload:()=>void}){
 const locale=useLocale(),t=locale==='ar'?ar:en,locked=write.busy||write.uncertain;
 return <>
  <Select id={`${id}-status`} label={t.ruleStatus} disabled={locked} value={status} messages={selectMessages(locale)} onValueChange={value=>{onStatus(value as RuleStatus);write.edited();}} options={ruleStatuses.map(value=>({value,label:t[value]}))}/>
  <Textarea id={`${id}-reason`} name="compatibility_reason" label={t.ruleReason} value={reason} disabled={locked} onValueChange={value=>{onReason(value.slice(0,1000));write.edited();}}/>
  <div className="bd-actions"><Button raised disabled={write.busy||(!write.uncertain&&(!ready||reason.trim().length<3))} onClick={onPublish}>{write.uncertain?t.ruleReconcile:t.saveRule}</Button><Button raised variant="outline" disabled={write.busy||fetching} onClick={onReload}>{t.reload}</Button></div>
  {loading&&<p className="bt-text" role="status">{t.loading}</p>}{write.uncertain&&<p className="bt-text" role="status">{t.rulePending}</p>}{write.saved&&<p className="bt-text" role="status">{t.ruleSaved}</p>}{(write.failed||unread)&&<p className="bt-text" role="alert">{t.ruleError}</p>}
 </>;
}
/** Publishes the rule for the exact five options of one customer request. */
export function RuleEditor({request,organization}:{request:BrandRequest;organization:string}){
 const locale=useLocale(),t=locale==='ar'?ar:en,access=useAccessContext();
 const[status,setStatus]=useState<RuleStatus>('manual_assessment'),[reason,setReason]=useState('');
 const rules=usePageRead(access.fingerprint?rulesRead(access.fingerprint,organization):null);
 const write=useRuleWrite(organization,()=>void rules.refetch());
 const newRule=useRef<string|null>(null);
 function publish(){
  void write.publish(()=>{
   const {base_model,caliber,selections}=request.configuration;
   // The request holds the fitting Catalog accepted for this movement; the shared request type leaves it open.
   const mounting=request.configuration.movement_mounting as Mounting;
   const option_ids=dimensions.map(d=>selections[d].option_id);
   const old=findRule(rules.data?.items,{base_model,caliber,mounting,option_ids});
   newRule.current??=crypto.randomUUID();
   return {id:old?.id??newRule.current,body:{expected_revision:old?.revision??0,base_model,caliber,option_ids,option_revisions:Object.fromEntries(dimensions.map(d=>[selections[d].option_id,selections[d].option_revision])),mounting,status,reason}};
  });
 }
 return <section className="bd-form"><h3 className="bt-heading">{t.rule}</h3>
  <Outcome id={`rule-${request.id}`} write={write} status={status} onStatus={setStatus} reason={reason} onReason={setReason} ready={!!rules.data} loading={rules.isPending} unread={!!rules.error} fetching={rules.isFetching} onPublish={publish} onReload={()=>void rules.refetch()}/>
 </section>;
}
/** Every published rule of the brand, and one form to add another, with or without a customer request. */
export function RulesTab({organization}:{organization:string}){
 const locale=useLocale(),t=locale==='ar'?ar:en,access=useAccessContext(),fingerprint=access.fingerprint;
 const rules=usePageRead(fingerprint?rulesRead(fingerprint,organization):null);
 const catalog=usePageRead(fingerprint?optionCatalogRead(fingerprint,organization):null);
 const movements=usePageRead(movementChoicesRead(organization));
 const[adding,setAdding]=useState(false);
 const reload=()=>{void rules.refetch();void catalog.refetch();void movements.refetch();};
 if(!rules.data){
  if(rules.isPending)return <State kind="loading" title={t.rulesTab} body={t.loading}/>;
  return <State kind="error" title={t.rulesTab} body={rules.error instanceof ApiError&&rules.error.status===403?t.denied:t.rulesError}><Button raised onClick={()=>void rules.refetch()}>{t.reload}</Button></State>;
 }
 const parts=catalog.data?.items??[],calibres=movements.data?.items??[];
 const name=(id:string)=>{
  const part=parts.find(item=>item.id===id);
  if(part)return `${t[part.kind]}: ${part.label[locale]}`;
  const movement=calibres.find(item=>item.id===id);
  return movement?`${t.movement}: ${locale==='ar'?movement.label_ar:movement.label_en}`:t.unlistedOption;
 };
 return <>
  {rules.data.items.length===0?<State title={t.rulesEmpty} body={t.rulesEmptyBody}/>:<section aria-label={t.rulesTab}><AnimatedList scopeKey={`${fingerprint}:${organization}`} className="bd-grid" items={rules.data.items} getKey={rule=>rule.id}>{rule=><Card className="bd-card">
   <h2 className="bt-heading"><bdi>{rule.base_model}</bdi> · <bdi>{rule.caliber}</bdi></h2>
   <StatusBadge tone={rule.status==='valid'?'success':rule.status==='incompatible'?'error':'warning'}>{t[rule.status]}</StatusBadge>
   <ul className="bd-parts">{rule.option_ids.map(id=><li key={id}>{name(id)}</li>)}</ul>
   <p className="bt-text">{rule.reason}</p>
  </Card>}</AnimatedList></section>}
  {rules.error&&<p className="bt-text" role="alert">{t.rulesError}</p>}
  {!adding?<div className="bd-actions"><Button raised onClick={()=>setAdding(true)}>{t.addRule}</Button><Button raised variant="outline" disabled={rules.isFetching} onClick={reload}>{t.reload}</Button></div>
   :catalog.data&&movements.data?<AddRule organization={organization} rules={rules.data.items} parts={catalog.data.items} movements={movements.data.items} partial={movements.data.partial} fetching={rules.isFetching} onSaved={()=>void rules.refetch()} onReload={reload} onClose={()=>setAdding(false)}/>
   :catalog.isPending||movements.isPending?<Card className="bd-card"><Skeleton size="title"/><Skeleton/></Card>
   :<State kind="error" title={t.addRule} body={t.choicesError}><Button raised onClick={()=>void retryFailed(catalog,movements)}>{t.reload}</Button><Button raised variant="outline" onClick={()=>setAdding(false)}>{t.close}</Button></State>}
 </>;
}
type Choice=Partial<Record<typeof offered[number]|'case'|'dial_fit'|'hands',string>>;
function AddRule({organization,rules,parts,movements,partial,fetching,onSaved,onReload,onClose}:{organization:string;rules:readonly Rule[];parts:readonly Option[];movements:readonly Movement[];partial:boolean;fetching:boolean;onSaved:()=>void;onReload:()=>void;onClose:()=>void}){
 const locale=useLocale(),t=locale==='ar'?ar:en,messages=selectMessages(locale);
 const[movementId,setMovementId]=useState(''),[base,setBase]=useState(''),[choice,setChoice]=useState<Choice>({}),[functions,setFunctions]=useState<string[]>([]);
 const[status,setStatus]=useState<RuleStatus>('manual_assessment'),[reason,setReason]=useState('');
 const write=useRuleWrite(organization,onSaved);
 const newRule=useRef<{combination:string;id:string}|null>(null);
 const locked=write.busy||write.uncertain;
 const movement=movements.find(item=>item.id===movementId);
 const fits=movement?parts.filter(part=>part.calibers.includes(movement.caliber)):[];
 const bases=[...new Set(fits.flatMap(part=>part.base_models))].sort();
 const matching=(kind:typeof offered[number])=>fits.filter(part=>part.kind===kind&&part.base_models.includes(base));
 const missing=movement&&base?offered.filter(kind=>matching(kind).length===0):[];
 const chosen=offered.map(kind=>matching(kind).find(part=>part.id===choice[kind]));
 const complete=!!movement&&!!base&&chosen.every(Boolean)&&!!choice.case&&!!choice.dial_fit&&!!choice.hands;
 const wanted:Combination|null=complete?{base_model:base,caliber:movement.caliber,option_ids:[...chosen.map(part=>part!.id),movement.id],mounting:{case:choice.case!,dial:choice.dial_fit!,hands:choice.hands!,functions}}:null;
 const existing=wanted?publishedRule(rules,wanted):undefined;
 const edit=(change:Choice)=>{setChoice(value=>({...value,...change}));write.edited();};
 function publish(){
  void write.publish(()=>{
   const combination=JSON.stringify(wanted);
   if(newRule.current?.combination!==combination)newRule.current={combination,id:crypto.randomUUID()};
   const versions=[...chosen.map(part=>[part!.id,part!.revision] as const),[movement!.id,movement!.revision] as const];
   return {id:existing?.id??newRule.current.id,body:{expected_revision:existing?.revision??0,...wanted!,mounting:existing?.mounting??wanted!.mounting,option_revisions:Object.fromEntries(versions),status,reason}};
  });
 }
 return <Card className="bd-card"><h2 className="bt-heading">{t.addRule}</h2>
  {movements.length===0?<p className="bt-text">{t.noMovements}</p>:<div className="bd-form">
   <Select id="bd-rule-movement" label={t.movement} disabled={locked} value={movementId||null} messages={messages} onValueChange={value=>{setMovementId(value);setBase('');setChoice({});setFunctions([]);write.edited();}} options={movements.map(item=>({value:item.id,label:`${locale==='ar'?item.label_ar:item.label_en} · ${item.caliber}`}))}/>
   {partial&&<p className="bt-text">{t.movementsPartial}</p>}
   {movement&&bases.length===0&&<p className="bt-text">{t.noBase}</p>}
   {movement&&bases.length>0&&<Select id="bd-rule-base" label={t.baseModel} disabled={locked} value={base||null} messages={messages} onValueChange={value=>{setBase(value);setChoice(({case:fitted,dial_fit,hands})=>({case:fitted,dial_fit,hands}));write.edited();}} options={bases.map(value=>({value,label:value}))}/>}
   {missing.map(kind=><p key={kind} className="bt-text">{t.missingKind.replace('{kind}',()=>t[kind])}</p>)}
   {movement&&base&&offered.map(kind=><Select key={kind} id={`bd-rule-${kind}`} label={t[kind]} disabled={locked||matching(kind).length===0} value={choice[kind]??null} messages={messages} onValueChange={value=>edit({[kind]:value})} options={matching(kind).map(part=>({value:part.id,label:part.available?part.label[locale]:`${part.label[locale]} (${t.retired})`}))}/>)}
   {movement&&base&&<>
    <Select id="bd-rule-case" label={t.fitCase} disabled={locked} value={choice.case??null} messages={messages} onValueChange={value=>edit({case:value})} options={movement.cases.map(value=>({value,label:value}))}/>
    <Select id="bd-rule-dial-fit" label={t.fitDial} disabled={locked} value={choice.dial_fit??null} messages={messages} onValueChange={value=>edit({dial_fit:value})} options={movement.dials.map(value=>({value,label:value}))}/>
    <Select id="bd-rule-hands" label={t.fitHands} disabled={locked} value={choice.hands??null} messages={messages} onValueChange={value=>edit({hands:value})} options={movement.hands.map(value=>({value,label:value}))}/>
    {movement.functions.length>0&&<fieldset className="bd-checks" disabled={locked}><legend className="bt-text">{t.fitFunctions}</legend>{movement.functions.map(value=><Checkbox key={value} label={value} checked={functions.includes(value)} onCheckedChange={on=>{setFunctions(current=>on?movement.functions.filter(item=>item===value||current.includes(item)):current.filter(item=>item!==value));write.edited();}}/>)}</fieldset>}
   </>}
   {existing&&!write.saved&&<p className="bt-text">{t.ruleExists}</p>}
   <Outcome id="bd-rule-new" write={write} status={status} onStatus={setStatus} reason={reason} onReason={setReason} ready={complete} loading={false} unread={false} fetching={fetching} onPublish={publish} onReload={onReload}/>
  </div>}
  <div className="bd-actions"><Button raised variant="outline" disabled={locked} onClick={onClose}>{t.close}</Button></div>
 </Card>;
}
