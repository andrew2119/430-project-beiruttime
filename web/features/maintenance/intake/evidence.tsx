'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { Button, Card, Checkbox, Label, Select, State, formatNumber } from '@beirut-time/ui/foundation';
import { ApiError } from '@/lib/api/client';
import { definePageRead } from '@/lib/page-speed/definition';
import { usePrivateRead } from '../private-read';
import { call, Recovery, useCopy, useWrite } from '../common';

type Evidence={id:string;kind:string;media_type:string;size:number};
const evidenceRead=definePageRead({key:(scope:string,organization:string,id:string)=>['maintenance-evidence',scope,organization,id],warm:'open-only',fresh:0,
  ask:(signal:AbortSignal,scope:string,organization:string,id:string)=>call<{items:Evidence[]}>(scope,`intake/records/${id}/evidence?organization_id=${encodeURIComponent(organization)}`,{signal})});
function content(file:File):Promise<string> {
  return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>typeof reader.result==='string'?resolve(reader.result.split(',')[1]):reject(new Error('invalid_file'));reader.onerror=()=>reject(new Error('invalid_file'));reader.readAsDataURL(file);});
}
export default function EvidencePanel({scope,organization,id,revision,changed,onDenied,readOnly=false}:{scope:string;organization:string;id:string;revision:number;readOnly?:boolean;changed:()=>void;onDenied:(error:unknown)=>void}) {
  const {t,locale}=useCopy();const fieldId=useId();const command=useWrite(scope,onDenied);
  const read=usePrivateRead(evidenceRead(scope,organization,id));
  useEffect(()=>{if(read.error instanceof ApiError&&[401,403].includes(read.error.status))onDenied(read.error);},[read.error,onDenied]);
  const retainedRevision=useRef<number|undefined>(undefined);
  const [safe,setSafe]=useState(false);
  const [file,setFile]=useState<File|null>(null);const [kind,setKind]=useState('condition_photo');const [invalid,setInvalid]=useState(false);const [downloadError,setDownloadError]=useState<{error:unknown;item:Evidence}>();
  const lifetime=useRef<AbortController|null>(null);
  useEffect(()=>{lifetime.current=new AbortController();return ()=>lifetime.current?.abort();},[]);
  useEffect(()=>{if(command.error&&!command.reference)retainedRevision.current=undefined;},[command.error,command.reference]);
  const query='?organization_id='+encodeURIComponent(organization);
  async function upload() {
    if(!file||readOnly)return;
    if(file.type.startsWith('image/')&&!safe){setInvalid(true);return;}
    if(file.size<1||file.size>262144||!['image/jpeg','image/png','image/webp','application/pdf'].includes(file.type)){setInvalid(true);return;}
    try {
      retainedRevision.current??=revision;
      const result=await command.save(`intake/records/${id}/evidence${query}`,{kind,safe_photo_declared:safe,media_type:file.type,content_base64:await content(file)},retainedRevision.current,'POST');
      if(result){retainedRevision.current=undefined;setFile(null);void read.refetch();changed();}
    } catch {setInvalid(true);}
  }
  async function download(item:Evidence) {
    setDownloadError(undefined);
    try {
      const signal=lifetime.current?.signal;if(!signal||signal.aborted)return;
      const result=await call<{content_base64:string}>(scope,`intake/evidence/${item.id}${query}`,{signal});
      if(signal.aborted)return;
      if(typeof result.content_base64!=='string'||result.content_base64.length>349528)throw new Error('invalid_file');
      const bytes=Uint8Array.from(atob(result.content_base64),c=>c.charCodeAt(0));
      const url=URL.createObjectURL(new Blob([bytes],{type:item.media_type}));const link=document.createElement('a');
      link.href=url;link.download='private-intake-'+item.id;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    } catch(error) {if(lifetime.current?.signal.aborted)return;if(error instanceof ApiError&&[401,403].includes(error.status)){setFile(null);onDenied(error);return;}setDownloadError({error,item});}
  }
  const messages={placeholder:t('evidenceKind'),filter:t('evidenceKind'),emptyTitle:t('empty'),emptyBody:t('emptyBody'),close:t('close'),loading:t('loading'),errorTitle:t('unavailable'),errorBody:t('unavailableBody'),retry:t('retry')};
  return <Card><h2>{t('privateEvidence')}</h2><p>{t('filesLimit')}</p>{!!read.error&&<Recovery error={read.error} retry={()=>void read.refetch()}/>} {read.isPending&&<p role="status">{t('loading')}</p>}{read.data&&(read.data.items.length===0?<State title={t('empty')} body={t('emptyBody')}/>:<ul>{read.data!.items.map(item=><li key={item.id}><p>{t(item.kind)} · {formatNumber(item.size,locale)} B</p><Button onClick={()=>void download(item)}>{t('downloadPrivate')}</Button></li>)}</ul>)}
    <form onSubmit={event=>{event.preventDefault();void upload();}}><fieldset disabled={command.locked||readOnly}>
      <Select label={t('evidenceKind')} value={kind} onValueChange={setKind} options={['condition_photo','prior_owner_record'].map(value=>({value,label:t(value)}))} messages={messages}/>
      <Label htmlFor={fieldId}>{t('privateFile')}</Label><input className="bt-input" id={fieldId} type="file" required accept="image/jpeg,image/png,image/webp,application/pdf" onChange={event=>setFile(event.target.files?.[0]??null)}/>
      <Checkbox label={t('safePhoto')} checked={safe} onCheckedChange={setSafe}/><Button type="submit" disabled={!file}>{t('attachPrivate')}</Button></fieldset></form>
    {invalid&&<p role="alert">{t('filesLimit')}</p>}{!!command.error&&<Recovery error={command.error} retry={()=>void upload()}/>}<p role="status">{command.pending?t('pending'):command.saved?t('saved'):command.reference?t('retrySame'):''}</p>{command.reference&&<bdi>{command.reference}</bdi>}{!!downloadError&&<Recovery error={downloadError.error} retry={()=>void download(downloadError.item)}/>}</Card>;
}
