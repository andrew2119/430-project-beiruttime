import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';
import type { Conversation, DeliveryValues, ThreadPage, ThreadStatus } from '@contracts/contracts-comms/messages';
export const base = '/api/web/v1/communications/v1/messages';
export const threadPath = (id:string) => `${base}/threads/${encodeURIComponent(id)}`;
/** Conversations are listed ten at a time; each one is checked against its owning record as it is read. */
export const LIST_PAGE = 10;
export const MESSAGE_PAGE = 20;
export const threadRead = definePageRead({key:(scope:string,cursor:number)=>['messages',scope,'threads',cursor],warm:'open-only',fresh:0,ask:(signal,scope:string,cursor:number)=>authenticatedRequest<ThreadPage>(`${base}/threads?cursor=${cursor}&limit=${LIST_PAGE}`,{accessFingerprint:scope,signal})});
export const conversationRead = definePageRead({key:(scope:string,id:string,cursor:number)=>['messages',scope,id,cursor],warm:'open-only',fresh:0,ask:(signal,scope:string,id:string,cursor:number)=>authenticatedRequest<Conversation>(`${threadPath(id)}?cursor=${cursor}&limit=${MESSAGE_PAGE}`,{accessFingerprint:scope,signal})});
export const statusRead = definePageRead({key:(scope:string,id:string)=>['messages',scope,id,'status'],warm:'open-only',fresh:0,ask:(signal,scope:string,id:string)=>authenticatedRequest<ThreadStatus>(`${threadPath(id)}/status`,{accessFingerprint:scope,signal})});
export const deliveryRead = definePageRead({key:(scope:string,id:string)=>['messages',scope,id,'delivery'],warm:'open-only',fresh:0,ask:(signal,scope:string,id:string)=>authenticatedRequest<DeliveryValues>(`${threadPath(id)}/delivery`,{accessFingerprint:scope,signal})});
