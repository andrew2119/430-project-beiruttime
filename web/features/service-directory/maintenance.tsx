'use client';
import { useCallback, useEffect, useState } from 'react';
import { Button, Card, Checkbox, Input, Textarea, Select, State, formatNumber } from '@beirut-time/ui/foundation';
import { request as publicRequest } from '@/lib/api/client';
import { businessLabel } from '@/shell/business-name';
import { definePageRead } from '@/lib/page-speed/definition';
import { usePageRead } from '@/lib/page-speed/read';
import { useSession } from '@/features/identity/session';
import { useLocale } from '@/shell/locale-context';
import { useAccessContext } from '@/shell/access-context';
import type { Business, Capability } from '@contracts/contracts-service/directory';
import { directoryPath, privateRequest, useCommandMutation, useJsonCommand } from './api';
import { selectMessages } from './select-messages';
import { privateReadDenied } from './private-read';
import en from './en.json';
import ar from './ar.json';
const maintenanceRead=definePageRead({key:(fingerprint:string,id:string)=>['directory-maintenance',fingerprint,id],warm:'open-only',fresh:0,ask:(signal,fingerprint,id)=>privateRequest<{profile:(Business&{published:boolean})|null}>(`${directoryPath}/maintenance/${id}`,{signal,accessFingerprint:fingerprint})});
// The names come from each business's public record. One that cannot be read is numbered instead.
const namesRead=definePageRead({key:(ids:string)=>['directory-maintenance-names',ids],warm:'open-only',ask:(signal,ids:string)=>Promise.all(ids.split(',').map(id=>publicRequest<{public_name:string}>(`/api/web/v1/identity/v1/businesses/${id}`,{signal}).then(record=>record.public_name,()=>null)))});
const capabilities:Capability[]=['maintenance','cleaning','polishing','repair','bracelet_fit','customization'];
type Draft={expected_revision:number;contact:string;visit_en:string;visit_ar:string;scope_en:string;scope_ar:string;capabilities:Capability[];published:boolean};
export function OfferingMaintenance({business,onBusinessChange,onLockChange}:{business:string;onBusinessChange:(id:string)=>void;onLockChange?:(locked:boolean)=>void}) {
  const session=useSession(), access=useAccessContext(),locale=useLocale(),t=locale==='ar'?ar:en;
  const grants=session?.principal.organization_grants?.filter(grant=>grant.permissions.includes('business.jobs.write'))??[];
  const [locked,setLocked]=useState(false);
  const lock=useCallback((value:boolean)=>{setLocked(value);onLockChange?.(value);},[onLockChange]);
  const names=usePageRead(grants.length?namesRead(grants.map(grant=>grant.organization_id).join(',')):null);
  const selected=grants.some(grant=>grant.organization_id===business)?business:grants[0]?.organization_id;
  const entry=usePageRead(access.fingerprint&&selected?maintenanceRead(access.fingerprint,selected):null);
  // The directory entry carries a name too, for when the business record cannot be read.
  const listedName=privateReadDenied(entry.error)?undefined:entry.data?.profile?.display_name;
  if(!selected)return null;
  const label=(index:number)=>{const name=names.data?.[index]||(grants[index].organization_id===selected?listedName:undefined);return name?businessLabel(name,locale):`${t.business} ${formatNumber(index+1,locale)}`;};
  return <Card className="directory-maintenance"><h2 id="directory-maintenance" tabIndex={-1}>{t.maintain}</h2><p className="bt-text">{t.maintenanceNotice}</p>
    <Select disabled={locked} label={t.business} value={selected} onValueChange={onBusinessChange} messages={selectMessages(locale)} options={grants.map((grant,index)=>({value:grant.organization_id,label:label(index)}))}/>
    <MaintenanceForm key={`${access.fingerprint}:${selected}`} business={selected} onLock={lock}/>
  </Card>;
}
export function MaintenanceForm({business,onLock}:{business:string;onLock:(locked:boolean)=>void}) {
  const access=useAccessContext(),locale=useLocale(),t=locale==='ar'?ar:en,command=useJsonCommand();
  const current=usePageRead(access.fingerprint?maintenanceRead(access.fingerprint,business):null);
  const [draft,setDraft]=useState<Draft|null>(null);
  const denied=privateReadDenied(current.error);
  const [accessDenied,setAccessDenied]=useState(false);
  const restored=current.isSuccess&&!current.isFetching;
  if(denied&&!accessDenied)setAccessDenied(true);
  else if(accessDenied&&!denied&&restored)setAccessDenied(false);
  const blocked=denied||(accessDenied&&!restored);
  if(blocked&&draft)setDraft(null);
  const profile=blocked?undefined:current.data?.profile;
  const value=draft??{expected_revision:profile?.revision??0,contact:profile?.contact??'',visit_en:profile?.visit_en??'',visit_ar:profile?.visit_ar??'',scope_en:profile?.scope_en??'',scope_ar:profile?.scope_ar??'',capabilities:profile?.capabilities??[],published:profile?.published??false};
  const save=useCommandMutation({mutationFn:()=>command(`${directoryPath}/businesses/${business}`,value,'PUT'),onSuccess:()=>{setDraft(null);void current.refetch();}});
  useEffect(()=>{onLock(save.isPending||save.needsRecovery);return()=>onLock(false);},[save.isPending,save.needsRecovery,onLock]);
  const unavailable=<div role="alert"><p className="bt-text">{t.editUnavailable}</p><Button variant="outline" onClick={()=>void current.refetch()}>{t.retry}</Button></div>;
  if(blocked)return unavailable;
  if(current.isPending&&!current.data)return <State kind="loading" title={t.business} body={t.loading}/>;
  if(current.isError&&!current.data)return unavailable;
  const stale=Boolean(draft&&draft.expected_revision!==(profile?.revision??0));
  return <form onSubmit={event=>{event.preventDefault();if(!stale||save.needsRecovery)save.mutate();}}>
    {(['contact','visit_en','visit_ar','scope_en','scope_ar'] as const).map(field=>field==='contact'?<Input key={field} label={t[field]} required value={value[field]} disabled={save.isPending||save.needsRecovery} onValueChange={text=>setDraft({...value,[field]:text})}/>:<Textarea key={field} label={t[field]} required value={value[field]} disabled={save.isPending||save.needsRecovery} onValueChange={text=>setDraft({...value,[field]:text})}/>)}
    {capabilities.filter(capability=>profile?.kind!=='dealer'||capability!=='customization').map(capability=><Checkbox key={capability} label={t[capability]} disabled={save.isPending||save.needsRecovery} checked={value.capabilities.includes(capability)} onCheckedChange={checked=>setDraft({...value,capabilities:checked?[...value.capabilities,capability]:value.capabilities.filter(item=>item!==capability)})}/>)}
    <Checkbox label={t.published} checked={value.published} disabled={save.isPending||save.needsRecovery} onCheckedChange={published=>setDraft({...value,published})}/>
    {current.isError&&<p role="alert">{t.refreshFailed}</p>}
    {stale&&<p role="alert">{t.stale}</p>}
    {save.isError&&<p role="alert">{t.recover}</p>}
    {save.isSuccess&&<p role="status">{t.profileSaved}</p>}
    <Button type="submit" disabled={save.isPending||!value.capabilities.length||(stale&&!save.needsRecovery)} aria-busy={save.isPending}>{save.isPending?t.saving:save.needsRecovery?t.retryOriginal:t.saveProfile}</Button>
    <Button type="button" variant="outline" disabled={save.isPending||save.needsRecovery} onClick={()=>{setDraft(null);void current.refetch();}}>{t.refresh}</Button>
  </form>;
}
