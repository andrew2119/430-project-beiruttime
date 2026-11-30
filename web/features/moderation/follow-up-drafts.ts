import { ApiError } from '@/lib/api/client';

type Body = Readonly<{reason:string;next_action:string}>;
type Submission = Readonly<{operationId:string;revision:number;body:Body}>;
type Draft = Body & {submitted?:Submission};

/** Owned by the access-scoped screen, independently of paginated queue rows. */
export class FollowUpDrafts {
  private drafts=new Map<string,Draft>();
  read(id:string):Draft {return this.drafts.get(id)??{reason:'',next_action:''};}
  edit(id:string,field:keyof Body,value:string) {
    const draft=this.read(id);
    if(!draft.submitted)this.drafts.set(id,{...draft,[field]:value});
  }
  prepare(id:string,revision:number):Submission {
    const draft=this.read(id);
    if(draft.submitted)return draft.submitted;
    const submitted=Object.freeze({operationId:crypto.randomUUID(),revision,body:Object.freeze({reason:draft.reason,next_action:draft.next_action})});
    this.drafts.set(id,{...draft,submitted});
    return submitted;
  }
  reject(id:string,submitted:Submission) {
    const draft=this.read(id);
    if(draft.submitted===submitted)this.drafts.set(id,{reason:draft.reason,next_action:draft.next_action});
  }
  clear() {this.drafts.clear();}
  complete(id:string) {this.drafts.delete(id);}
}

/** Only a conclusive rejection permits editing a submitted command. */
export function correctableFollowUp(error:unknown):boolean {
  return error instanceof ApiError && (error.status===422 || (error.status===409 && error.code==='stale_revision'));
}
