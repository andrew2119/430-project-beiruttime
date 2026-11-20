import type {ActivityView,CurrentActivity} from '@contracts/contracts-comms/buyer-workspace';
import {definePageRead} from '@/lib/page-speed/definition';
import {authenticatedRequest} from './session';

export const activityRead=definePageRead({
  key:(access:string,view:ActivityView,cursor:string|null)=>['L16','buyer-activity',access,view,cursor],
  fresh:5000,warm:'open-only',
  ask:(signal,access:string,view:ActivityView,cursor:string|null)=>{
    const params=new URLSearchParams({view});
    if(cursor) params.set('cursor',cursor);
    return authenticatedRequest<CurrentActivity>(`/api/web/v1/communications/v1/buyer-workspace/v2?${params}`,{signal,accessFingerprint:access});
  },
});
