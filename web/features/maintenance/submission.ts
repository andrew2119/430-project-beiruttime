import type { MaintenanceRequestV1, MaintenanceResultV1 } from '@contracts/contracts-service/maintenance/v1';
export type PreparedPhoto={operation_id:string;media_type:string;content_base64:string};
export type RequestTransport={upload:(photo:PreparedPhoto,body:MaintenanceRequestV1,signal:AbortSignal)=>Promise<string>;lookup?:(body:MaintenanceRequestV1,signal:AbortSignal)=>Promise<MaintenanceResultV1>;submit:(body:MaintenanceRequestV1,signal:AbortSignal)=>Promise<MaintenanceResultV1>};
export class ContextReviewRequired extends Error {}
/** A lost response retains both the submission reference and acknowledged uploads. */
export class Submission {
  private references:string[]=[];
  readonly bindings:readonly MaintenanceRequestV1[];
  constructor(readonly body:MaintenanceRequestV1,readonly photos:readonly PreparedPhoto[],previous:readonly MaintenanceRequestV1[]=[] ) {
    if(previous.length>=100)throw new Error('context_review_limit');
    if(previous.some(item=>item.operation_id!==body.operation_id||item.actor_id!==body.actor_id||item.subject_id!==body.subject_id||item.watch_id!==body.watch_id))throw new Error('response_scope');
    this.bindings=[body,...previous];
  }
  revise(body:MaintenanceRequestV1) {
    if(body.organization_id!==this.body.organization_id)throw new Error('response_scope');
    const next=new Submission(body,this.photos,this.bindings);
    next.references=[...this.references];
    return next;
  }
  async run(transport:RequestTransport,signal:AbortSignal) {
    for(let index=this.references.length;index<this.photos.length;index++) {
      if(signal.aborted)throw new Error('access_changed');
      this.references.push(await transport.upload(this.photos[index],this.body,signal));
    }
    if(signal.aborted)throw new Error('access_changed');
    let result:MaintenanceResultV1;
    try {
      result=await transport.submit({...this.body,photo_refs:[...this.references]},signal);
    } catch(error) {
      if(signal.aborted)throw new Error('access_changed');
      if(!transport.lookup||typeof error!=='object'||error===null||!('status' in error)||error.status!==409)throw error;
      let recovered:MaintenanceResultV1|undefined;
      const organizations=new Set<string>();
      for(const binding of this.bindings) {
        if(organizations.has(binding.organization_id))continue;
        organizations.add(binding.organization_id);
        try {recovered=await transport.lookup(binding,signal);break;} catch(lookupError) {
          if(signal.aborted)throw new Error('access_changed');
          if(typeof lookupError!=='object'||lookupError===null||!('status' in lookupError)||lookupError.status!==404)throw lookupError;
        }
      }
      if(!recovered)throw new ContextReviewRequired('review_current_context');
      result=recovered;
    }
    if(signal.aborted)throw new Error('access_changed');
    if(!Number.isSafeInteger(result.revision)||result.revision<0||!['submitted','denied','stale','pending'].includes(result.state)||!this.bindings.some(binding=>
      result.schema_version===binding.schema_version&&result.subject_id===binding.subject_id&&result.watch_revision===binding.watch_revision&&result.capability_revision===binding.capability_revision&&result.policy_revision===binding.policy_revision&&result.expected_revision===binding.expected_revision&&result.operation_id===binding.operation_id&&result.actor_id===binding.actor_id&&result.organization_id===binding.organization_id&&result.watch_id===binding.watch_id))throw new Error('response_scope');
    return result;
  }
}

export function validPhotos(files:readonly Pick<File,'size'|'type'>[]):boolean {
  return files.length<=10&&files.every(file=>file.size>=1&&file.size<=262144&&['image/jpeg','image/png','image/webp'].includes(file.type));
}
