'use client';
import { useEffect, useId, useState } from 'react';
import { BidiReference } from '@beirut-time/ui';
import { Button, Card, Label } from '@beirut-time/ui/foundation';
import { OperationSelect } from './select';
import { ApiError } from '@/lib/api/client';
import { operationsRequest } from './api';
import { Submissions } from './submissions';
import { CommandState, LoadState, useCommand, useCopy, useResource } from './common';

type Evidence = {id:string;kind:string;media_type:string;size:number};
function asBase64(file:File):Promise<string> {
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>typeof reader.result==='string'?resolve(reader.result.split(',')[1]):reject(new ApiError(422,'invalid_evidence',''));
    reader.onerror=()=>reject(new ApiError(422,'invalid_evidence',''));
    reader.readAsDataURL(file);
  });
}

export async function privateUploadBody(file:File,kind:string,submissions:Submissions,signal:AbortSignal) {
  const accessRevision=submissions.privateAccessRevision();
  const content_base64=await asBase64(file);
  if(signal.aborted||accessRevision!==submissions.privateAccessRevision())throw new ApiError(403,'forbidden','');
  return {kind,media_type:file.type,content_base64};
}

export default function EvidencePanel({token,id,revision,query,onChange,submissions,onAccessDenied}:{onAccessDenied?:(error:unknown)=>void;submissions:Submissions;token:string;id:string;revision:number;query:string;onChange:()=>void}) {
  const {t,locale}=useCopy();
  const fileInputId=useId();
  const resource=useResource<{items:Evidence[]}>(token,'service-operations',`intake/records/${id}/evidence${query}`);
  const command=useCommand();
  const uploadName=`evidence:${query}:${id}`;
  const [lastAction,setLastAction]=useState<'upload'|'download'>('upload');
  const [file,setFile]=useState<File|null>(null);
  const [kind,setKind]=useState('condition_photo');
  const accessError=[resource.error,command.error].find(error=>error instanceof ApiError && [401,403].includes(error.status));
  const denied=!!accessError;
  if(denied&&file)setFile(null);
  useEffect(()=>{
    if(accessError) {
      const cleared=submissions.clearPrivateIntake();
      if(cleared)onChange();
      onAccessDenied?.(accessError);
    }
  },[accessError,submissions,onChange,onAccessDenied]);
  async function upload(event:React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); if(!file&&!submissions.has(uploadName))return;
    setLastAction('upload');
    const result=await command.invoke(uploadName,async(_key,signal)=>{
      let submitted=submissions.get(uploadName);
      if(!submitted) {
        if(!file)return;
        if(file.size>262144||file.size<1)throw new ApiError(422,'invalid_evidence','');
        const body=await privateUploadBody(file,kind,submissions,signal);
        submitted=submissions.prepare(uploadName,`intake/records/${id}/evidence${query}`,body,revision);
        onChange();
      }
      return submissions.send(uploadName,submitted,token,signal,'service-operations');
    });
    if(result){setFile(null);resource.refresh();onChange();}
  }
  async function download(item:Evidence) {
    setLastAction('download');
    await command.invoke('download:'+item.id,async(_key,signal)=>{
      const result=await operationsRequest<{content_base64:string}>(token,'service-operations',`intake/evidence/${item.id}${query}`,{signal});
      if(signal.aborted)return;
      let bytes:Uint8Array<ArrayBuffer>;
      try {
        if(typeof result.content_base64!=='string'||result.content_base64.length>349528)throw new Error('Invalid private file');
        bytes=Uint8Array.from(atob(result.content_base64),character=>character.charCodeAt(0));
      } catch {throw new ApiError(503,'unavailable','');}
      const blob=new Blob([bytes],{type:item.media_type});
      const url=URL.createObjectURL(blob);
      const extension=({'image/jpeg':'jpg','image/png':'png','image/webp':'webp','application/pdf':'pdf'} as Record<string,string>)[item.media_type]??'bin';
      const anchor=document.createElement('a');anchor.href=url;anchor.download='private-intake-'+item.id+'.'+extension;anchor.click();
      setTimeout(()=>URL.revokeObjectURL(url),1000);
      return true;
    });
  }
  if(denied)return <LoadState loading={false} error={accessError} refresh={resource.refresh}/>;
  return <Card><h2>{t('privateEvidence')}</h2><p className="ops-muted">{t('privateEvidenceHint')}</p><LoadState loading={resource.loading} error={resource.error} refresh={resource.refresh}/><ul className="ops-records">{resource.data?.items.map(item=><li key={item.id}><div><p>{t(item.kind)} · {item.size.toLocaleString(locale)} B</p><BidiReference>{item.id}</BidiReference></div><Button type="button" variant="outline" disabled={command.pending} onClick={()=>void download(item)}>{t('downloadPrivate')}</Button></li>)}</ul>
    <form className="ops-form" onSubmit={upload} aria-busy={command.pending}><fieldset className="ops-form-fields" disabled={command.pending}><OperationSelect label={t('evidenceKind')} value={kind} onValueChange={value=>!submissions.has(uploadName)&&setKind(value)} options={['condition_photo','prior_owner_record'].map(value=>({value,label:t(value)}))}/><div className="bt-field"><Label htmlFor={fileInputId}>{t('privateFile')}</Label><input id={fileInputId} className="bt-input" type="file" disabled={submissions.has(uploadName)} required={!submissions.has(uploadName)} accept="image/jpeg,image/png,image/webp,application/pdf" onChange={event=>setFile(event.target.files?.[0]??null)}/></div><Button type="submit" disabled={(!file&&!submissions.has(uploadName))||command.pending}>{t(submissions.has(uploadName)?'retry':'attachPrivate')}</Button></fieldset></form><CommandState pending={command.pending} error={command.error} saved={command.saved} successKey={lastAction==='download'?'downloadReady':'saved'}/></Card>;
}


export function EvidenceRecovery({token,submissions,onChange,onAccessDenied}:{token:string;submissions:Submissions;onChange:()=>void;onAccessDenied?:(error:unknown)=>void}) {
  const {t}=useCopy();
  const command=useCommand();
  const uploads=submissions.evidence();
  const accessError=command.error instanceof ApiError && [401,403].includes(command.error.status)?command.error:undefined;
  useEffect(()=>{
    if(accessError)onAccessDenied?.(accessError);
  },[accessError,onAccessDenied]);
  async function retry(name:string,submitted:NonNullable<ReturnType<Submissions['get']>>) {
    await command.invoke(submitted.operationId,(_key,signal)=>submissions.send(name,submitted,token,signal,'service-operations'));
    onChange();
  }
  if(accessError)return <CommandState pending={false} error={accessError}/>;
  if(!uploads.length)return null;
  return <Card><h2>{t('pendingEvidence')}</h2><p>{t('pendingEvidenceBody')}</p><ul className="ops-records">{uploads.map(({name,submission})=><li key={submission.operationId}><BidiReference>{submission.operationId}</BidiReference><Button type="button" variant="outline" disabled={command.pending} onClick={()=>void retry(name,submission)}>{t('retryEvidence')}</Button></li>)}</ul><CommandState pending={command.pending} error={command.error} saved={command.saved}/></Card>;
}
