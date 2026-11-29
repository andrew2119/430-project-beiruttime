'use client';
import { useRef, useState } from 'react';
import { AnimatedList, Button, Card, Checkbox, Input, Select, State, StatusBadge } from '@beirut-time/ui/foundation';
import { optionsApi, type OfferingWrite } from '@/features/brand-options/api';
import { selectMessages } from '@/features/service-directory/select-messages';
import { useAccessContext } from '@/shell/access-context';
import { useLocale } from '@/shell/locale-context';
import { ApiError } from '@/lib/api/client';
import { usePageRead } from '@/lib/page-speed/read';
import { components, constructions, draftOf, isPart, partKinds, provenances, readDraft, retired, type Draft, type Part, type PartKind } from './option-fields';
import { optionCatalogRead } from './read';
import en from './en.json';
import ar from './ar.json';

type Copy=typeof en;
type Command={kind:PartKind;id:string;body:OfferingWrite};
type Panel={mode:'add'|'edit'|'retire';kind:PartKind;id:string;part?:Part};
const refusals:Record<string,keyof Copy>={offering_denied:'optionDenied',stale_option:'optionStale',invalid_option:'optionInvalid',catalog_limit:'optionLimit',idempotency_conflict:'optionConflict'};

/** One write at a time. An unanswered one keeps its identifier, body and key until the server answers. */
function useOptionWrite(organization:string,onSettled:()=>void){
 const[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[saved,setSaved]=useState(false),[failure,setFailure]=useState<keyof Copy|null>(null);
 const pending=useRef<(Command&{key:string})|null>(null);
 async function publish(next:()=>Command):Promise<'saved'|'stale'|'failed'>{
  pending.current??={...next(),key:crypto.randomUUID()};
  const command=pending.current;
  setBusy(true);setSaved(false);setFailure(null);setUncertain(true);
  try{
   await optionsApi.publish(organization,command.kind,command.id,command.body,command.key);
   pending.current=null;setUncertain(false);setSaved(true);onSettled();return 'saved';
  }catch(e){
   const code=e instanceof ApiError?e.code:'';
   setFailure(refusals[code]??'optionUnavailable');
   if(e instanceof ApiError&&e.status<500){pending.current=null;setUncertain(false);if(code==='stale_option'){onSettled();return 'stale';}}
   return 'failed';
  }finally{setBusy(false);}
 }
 return {busy,uncertain,saved,failure,publish,clear:()=>{setSaved(false);setFailure(null);}};
}
/** The brand's own colours, materials and dials: add, change and retire, without any customer request. */
export function OptionsTab({organization}:{organization:string}){
 const locale=useLocale(),t:Copy=locale==='ar'?ar:en,access=useAccessContext(),fingerprint=access.fingerprint;
 const catalog=usePageRead(fingerprint?optionCatalogRead(fingerprint,organization):null);
 const write=useOptionWrite(organization,()=>void catalog.refetch());
 const[panel,setPanel]=useState<Panel|null>(null);
 if(!catalog.data){
  if(catalog.isPending)return <State kind="loading" title={t.optionsTab} body={t.loading}/>;
  return <State kind="error" title={t.optionsTab} body={t.optionsError}><Button raised onClick={()=>void catalog.refetch()}>{t.reload}</Button></State>;
 }
 const locked=write.busy||write.uncertain;
 const open=(next:Panel|null)=>{write.clear();setPanel(next);};
 const send=async(next:()=>Command)=>{if(await write.publish(next)!=='failed')setPanel(null);};
 const parts=catalog.data.items.filter(isPart);
 const form=(current:Panel)=><OptionForm key={current.id} panel={current} busy={write.busy} uncertain={write.uncertain} onEdit={write.clear} onSubmit={body=>void send(()=>({kind:current.kind,id:current.id,body}))} onClose={()=>open(null)}/>;
 return <>
  {write.saved&&<p className="bt-text" role="status">{t.optionSaved}</p>}
  {write.failure&&<p className="bt-text" role="alert">{t[write.failure]}</p>}
  {write.uncertain&&!write.busy&&<p className="bt-text" role="status">{t.optionPending}</p>}
  {catalog.error&&<p className="bt-text" role="alert">{t.optionsError}</p>}
  {partKinds.map(kind=>{
   const own=parts.filter(part=>part.kind===kind);
   return <section key={kind} className="bd-kind" aria-labelledby={`bd-${kind}-heading`}>
    <h2 id={`bd-${kind}-heading`} className="bt-heading">{t[`${kind}Heading`]}</h2>
    {own.length===0?<p className="bt-text">{t[`${kind}Empty`]}</p>:<AnimatedList scopeKey={`${fingerprint}:${organization}:${kind}`} className="bd-grid" items={own} getKey={part=>part.id}>{part=><Card className="bd-card">
     <h3 className="bt-heading">{part.label[locale]}</h3>
     <StatusBadge tone={part.available?'success':'neutral'}>{part.available?t.offered:t.retired}</StatusBadge>
     {part.kind==='color'&&<span className="bd-swatch" aria-hidden="true" style={{backgroundColor:/^#[\da-f]{6}$/i.test(part.details.swatch)?part.details.swatch:undefined}}/>}
     <p className="bt-text">{t[`part_${part.component}` as keyof Copy]} · {t.baseModels}: <bdi>{part.base_models.join(', ')}</bdi> · {t.calibers}: <bdi>{part.calibers.join(', ')}</bdi></p>
     {panel?.id===part.id&&panel.mode==='edit'?form(panel)
      :panel?.id===part.id&&panel.mode==='retire'?<div className="bd-form" role="group" aria-label={t.retireOption}>
       <p className="bt-text">{t.retireConfirm.replace('{name}',()=>part.label[locale])}</p>
       <div className="bd-actions"><Button raised variant="destructive" disabled={write.busy} onClick={()=>void send(()=>({kind,id:part.id,body:retired(part)}))}>{write.uncertain?t.retrySave:t.confirmRetire}</Button><Button raised variant="outline" disabled={locked} onClick={()=>open(null)}>{t.keep}</Button></div>
      </div>
      :<div className="bd-actions"><Button raised variant="outline" disabled={locked||catalog.isFetching} aria-label={`${t.editOption} ${part.label[locale]}`} onClick={()=>open({mode:'edit',kind,id:part.id,part})}>{t.editOption}</Button>{part.available&&<Button raised variant="outline" disabled={locked||catalog.isFetching} aria-label={`${t.retireOption} ${part.label[locale]}`} onClick={()=>open({mode:'retire',kind,id:part.id,part})}>{t.retireOption}</Button>}</div>}
    </Card>}</AnimatedList>}
    {panel?.mode==='add'&&panel.kind===kind?<Card className="bd-card"><h3 className="bt-heading">{t[`${kind}Add`]}</h3>{form(panel)}</Card>
     :<div className="bd-actions"><Button raised disabled={locked} onClick={()=>open({mode:'add',kind,id:crypto.randomUUID()})}>{t[`${kind}Add`]}</Button></div>}
   </section>;
  })}
 </>;
}
function OptionForm({panel,busy,uncertain,onEdit,onSubmit,onClose}:{panel:Panel;busy:boolean;uncertain:boolean;onEdit:()=>void;onSubmit:(body:OfferingWrite)=>void;onClose:()=>void}){
 const locale=useLocale(),t:Copy=locale==='ar'?ar:en,messages=selectMessages(locale),kind=panel.kind;
 const[draft,setDraft]=useState<Draft>(()=>draftOf(kind,panel.part));
 const[available,setAvailable]=useState(panel.part?.available??true);
 const[tried,setTried]=useState(false);
 const locked=busy||uncertain,{body,problems}=readDraft(kind,draft,available,panel.part?.revision??0);
 const id=(name:string)=>`bd-option-${panel.id}-${name}`;
 const set=(name:string,value:string)=>{setDraft(current=>({...current,[name]:value}));onEdit();};
 const problem=(name:string)=>tried&&problems[name]?t[`problem_${problems[name]}`]:undefined;
 const field=(name:string,label:string,hint?:string)=><Input key={name} id={id(name)} label={label} hint={hint} error={problem(name)} disabled={locked} value={draft[name]??''} onValueChange={value=>set(name,value)}/>;
 const pair=(name:'label'|'color'|'finish'|'coating'|'material'|'substrate'|'dial'|'hands'|'markers',hint?:string)=><>{field(`${name}_en`,t[`${name}En`],hint)}{field(`${name}_ar`,t[`${name}Ar`])}</>;
 const select=(name:string,label:string,values:readonly string[],text:(value:string)=>string)=><div><Select id={id(name)} label={label} disabled={locked} value={draft[name]||null} messages={messages} onValueChange={value=>set(name,value)} options={values.map(value=>({value,label:text(value)}))}/>{problem(name)&&<p className="bt-field-error" role="alert">{problem(name)}</p>}</div>;
 function submit(){setTried(true);if(body)onSubmit(body);}
 return <div className="bd-form">
  {kind!=='dial'&&select('component',t.component,components,value=>t[`part_${value}` as keyof Copy])}
  {pair('label')}
  {field('base_models',t.baseModels,t.codesHint)}{field('calibers',t.calibers,t.codesHint)}
  {kind==='color'&&<>{pair('color')}{pair('finish')}{pair('coating',t.coatingHint)}{field('swatch',t.swatch,t.swatchHint)}</>}
  {kind==='material'&&<>{pair('material')}{field('grade',t.grade)}{select('construction',t.construction,constructions,value=>t[`construction_${value}` as keyof Copy])}
   {(draft.construction==='plating'||draft.construction==='coating')&&<>{pair('substrate')}{field('thickness',t.thickness)}</>}</>}
  {kind==='dial'&&<>{pair('dial')}{pair('hands')}{pair('markers')}{select('provenance',t.provenance,provenances,value=>t[`provenance_${value}` as keyof Copy])}{field('source_reference',t.sourceReference)}</>}
  {panel.mode==='edit'&&<Checkbox id={id('available')} label={t.offeredToCustomers} disabled={locked} checked={available} onCheckedChange={value=>{setAvailable(value);onEdit();}}/>}
  {tried&&!body&&<p className="bt-text" role="alert">{t.checkFields}</p>}
  <div className="bd-actions"><Button raised disabled={busy} onClick={submit}>{uncertain?t.retrySave:t.saveOption}</Button><Button raised variant="outline" disabled={locked} onClick={onClose}>{t.close}</Button></div>
 </div>;
}
