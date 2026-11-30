import { definePageRead } from '@/lib/page-speed/definition';
import { authenticatedRequest } from '@/features/identity/session';
import type { Follow, FollowPage } from '@contracts/contracts-comms/seller-follows';
export const base = '/api/web/v1/communications/v1/seller-follows';
export type PublicationNotice = {id:string;watch:string;seller_id?:string;title?:string|null;seller_name?:string|null;occurred:string;sample:boolean;read_at:string|null;cleared_at:string|null;notice_revision:number};
export type Notices = {items:PublicationNotice[];total:number;unread?:number;page:number;page_size:50};
export const followingRead = definePageRead({key:(scope:string,page:number)=>['seller-follows.v1',scope,page],ask:(signal,scope,page)=>authenticatedRequest<FollowPage>(`${base}?page=${page}`,{signal,accessFingerprint:scope}),warm:'open-only'});
export const noticesRead = definePageRead({key:(scope:string,page:number)=>['seller-publications.v1',scope,page],ask:(signal,scope,page)=>authenticatedRequest<Notices>(`${base}/notices?page=${page}`,{signal,accessFingerprint:scope}),warm:'open-only'});
export const followRead = definePageRead({key:(scope:string,seller:string)=>['seller-follow.v1',scope,seller],ask:(signal,scope,seller)=>authenticatedRequest<Follow>(`${base}/sellers/${encodeURIComponent(seller)}`,{signal,accessFingerprint:scope}),warm:'open-only',fresh:0});
