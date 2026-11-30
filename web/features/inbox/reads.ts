import type { BusinessInbox, Inbox } from '@contracts/contracts-comms/inbox';
import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';
export const inboxBase = '/api/web/v1/communications/v1/inbox';
export type NoticePreferences = {optional_enabled:boolean;revision:number};
export const inboxRead = definePageRead({
  key:(scope:string,cursor:string|null)=>['inbox',scope,'notices',cursor],
  ask:(signal:AbortSignal,scope:string,cursor:string|null)=>authenticatedRequest<Inbox>(inboxBase+(cursor?'?cursor='+encodeURIComponent(cursor):''),{signal,accessFingerprint:scope}),
  warm:'open-only',
});
export const noticePreferencesRead = definePageRead({
  key:(scope:string)=>['inbox',scope,'preferences'],
  ask:(signal:AbortSignal,scope:string)=>authenticatedRequest<NoticePreferences>(inboxBase+'/preferences',{signal,accessFingerprint:scope}),
  warm:'open-only',
});
// Business notices belong to the business; the server rechecks business.jobs.write on every read.
export const businessInboxBase = (organizationId:string) => inboxBase+'/businesses/'+encodeURIComponent(organizationId);
export const businessInboxRead = definePageRead({
  key:(scope:string,organizationId:string,cursor:string|null)=>['inbox',scope,'business',organizationId,cursor],
  ask:(signal:AbortSignal,scope:string,organizationId:string,cursor:string|null)=>authenticatedRequest<BusinessInbox>(businessInboxBase(organizationId)+(cursor?'?cursor='+encodeURIComponent(cursor):''),{signal,accessFingerprint:scope}),
  warm:'open-only',
});
/** Businesses this session may act for on care jobs, in a stable order. Showing a section is a hint; the server decides access. */
export function careJobBusinesses(grants:readonly {organization_id:string;permissions:readonly string[]}[]) {
  return [...new Set(grants.filter(grant=>grant.permissions.includes('business.jobs.write')).map(grant=>grant.organization_id))].sort();
}
