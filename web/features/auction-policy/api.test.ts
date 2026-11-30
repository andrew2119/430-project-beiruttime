import {beforeEach,expect,it,vi} from 'vitest';
const call=vi.hoisted(()=>vi.fn());
vi.mock('@/features/identity/session',()=>({authenticatedRequest:call}));
import {readSellerPolicy,readLegacyOperation,requestSellerAction} from './api';
import {ApiError} from '@/lib/api/client';
beforeEach(()=>call.mockReset());
it('reads current private policy with current identity and business scope',async()=>{
 call.mockResolvedValueOnce({});
 await readSellerPolicy('auction','seller-session',undefined,'selected-business');
 expect(call.mock.calls[0][0]).toContain('/v2/seller/auctions/auction/policy?organization_id=selected-business');
 expect(call.mock.calls[0][1]).toMatchObject({accessFingerprint:'seller-session'});
 expect(call.mock.calls[0][1].method).toBeUndefined();
});
it('reads only the current buyer historical operation and never posts',async()=>{
 call.mockResolvedValueOnce({operation:null});
 await readLegacyOperation('auction','buyer-session');
 expect(call.mock.calls[0][0]).toContain('/v2/auctions/auction/my-prebid');
 expect(call.mock.calls[0][1]).toMatchObject({accessFingerprint:'buyer-session'});
 expect(call.mock.calls[0][1].method).toBeUndefined();
});
it('sends the seller action once with the current revision, its key and the business scope',async()=>{
 call.mockResolvedValueOnce({operation_id:'op',status:'pending',code:'cancellation_pending',action:'cancel'});
 const outcome=await requestSellerAction('auction','seller-session',{action:'cancel',reason:'No longer for sale',revision:4,key:'attempt'},'selected-business');
 expect(outcome.code).toBe('cancellation_pending');
 expect(call).toHaveBeenCalledTimes(1);
 expect(call.mock.calls[0][0]).toBe('/api/web/v1/auction/v1/auctions/auction/exceptions?organization_id=selected-business');
 expect(call.mock.calls[0][1]).toMatchObject({method:'POST',accessFingerprint:'seller-session',headers:{'Idempotency-Key':'attempt','If-Match':'"4"'}});
 expect(JSON.parse(call.mock.calls[0][1].body)).toEqual({action:'cancel',reason:'No longer for sale'});
});
it('reads the recorded result by the same key after a lost reply, and never asks again',async()=>{
 call.mockRejectedValueOnce(new ApiError(503,'unavailable','')).mockResolvedValueOnce({operation_id:'op',status:'succeeded',code:'seller_ended',action:'seller_end'});
 const outcome=await requestSellerAction('auction','seller-session',{action:'seller_end',reason:'Sold the watch privately',revision:2,key:'attempt'},'selected-business');
 expect(outcome.code).toBe('seller_ended');
 expect(call).toHaveBeenCalledTimes(2);
 expect(call.mock.calls[1][0]).toBe('/api/web/v1/auction/v1/auction-operations/by-key/attempt?organization_id=selected-business');
 expect(call.mock.calls[1][1].method).toBeUndefined();
});
it('passes a refusal straight back without a second read',async()=>{
 call.mockRejectedValueOnce(new ApiError(422,'reason_required',''));
 await expect(requestSellerAction('auction','seller-session',{action:'cancel',reason:'short',revision:1,key:'attempt'})).rejects.toMatchObject({status:422,code:'reason_required'});
 expect(call).toHaveBeenCalledTimes(1);
});
