import { operationsRequest, mutation } from './api';
import { ApiError } from '@/lib/api/client';
import { correctableFollowUp } from './follow-up-drafts';

const intakeRejections = new Set(['custody_scope_mismatch', 'custody_unconfirmed', 'immutable_custody', 'intake_exists']);

function correctableIntake(name:string,error:unknown):boolean {
  return name.startsWith('intake:') && error instanceof ApiError &&
    ((error.status===409 && intakeRejections.has(error.code)) || error.status===428);
}

type Submission = Readonly<{operationId:string;path:string;body:Readonly<Record<string,unknown>>;revision?:number}>;

/** In-memory submissions belong to the current access scope, above case panels. */
export class Submissions {
  private pending=new Map<string,Submission>();
  private accessRevision=0;
  privateAccessRevision() {return this.accessRevision;}
  clearPrivateIntake() {
    this.accessRevision+=1;
    let cleared=false;
    for(const name of this.pending.keys()) {
      if(name.startsWith('intake:')||name.startsWith('evidence:')) {this.pending.delete(name);cleared=true;}
    }
    return cleared;
  }
  clearReviewerSubmissions() {
    const caseIds=new Set<string>();
    for(const name of this.pending.keys()) {
      if(name.startsWith('release:')||name.startsWith('decision:')) {
        caseIds.add(name.slice(name.indexOf(':')+1));
        this.pending.delete(name);
      }
    }
    return caseIds;
  }
  clearCase(id:string) {
    for(const name of [`decision:${id}`,`appeal:${id}`,`release:${id}`])this.pending.delete(name);
  }
  releases() {return [...this.pending.entries()].filter(([name])=>name.startsWith('release:')).map(([name,submission])=>({id:name.slice('release:'.length),submission}));}
  evidence() {return [...this.pending.entries()].filter(([name])=>name.startsWith('evidence:')).map(([name,submission])=>({name,submission}));}
  has(name:string) {return this.pending.has(name);}
  get(name:string) {return this.pending.get(name);}
  body(name:string) {return this.pending.get(name)?.body;}
  prepare(name:string,path:string,body:Record<string,unknown>,revision?:number):Submission {
    const previous=this.pending.get(name);
    if(previous)return previous;
    const submitted=Object.freeze({operationId:crypto.randomUUID(),path,body:Object.freeze({...body}),revision});
    this.pending.set(name,submitted);
    return submitted;
  }
  async send<T>(name:string,submitted:Submission,token:string,signal:AbortSignal,service:'trust'|'service-operations'='trust',method:'POST'|'PUT'='POST'):Promise<T> {
    if(this.pending.get(name)!==submitted)throw new ApiError(403,'forbidden','');
    try {
      const result=await operationsRequest<T>(token,service,submitted.path,mutation(method,submitted.operationId,submitted.body,submitted.revision,signal));
      if(this.pending.get(name)===submitted)this.pending.delete(name);
      return result;
    } catch(error) {
      if(service==='trust' && error instanceof ApiError && [401,403].includes(error.status)) {
        const caseId=submitted.path.match(/^moderation\/cases\/([^/]+)/)?.[1];
        if(caseId)this.clearCase(caseId);
        else this.pending.delete(name);
      }
      if(service==='service-operations' && error instanceof ApiError && [401,403].includes(error.status))this.clearPrivateIntake();
      if((correctableIntake(name,error)||correctableFollowUp(error)||(name==='report' && error instanceof ApiError && error.status===404))&&this.pending.get(name)===submitted)this.pending.delete(name);
      throw error;
    }
  }
}

export function intakeRevisionChanged(sourceRevision:number|undefined,currentRevision:number|undefined):boolean {
  return currentRevision!==undefined && sourceRevision!==currentRevision;
}
