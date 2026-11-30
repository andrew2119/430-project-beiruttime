import {beforeEach,expect,it,vi} from 'vitest';
const request=vi.hoisted(()=>vi.fn());
vi.mock('@/features/identity/session',()=>({authenticatedRequest:request}));
import {recipientRead} from '../../../../web/features/payout-recipients/read';
const scope={owner:'access-one',subject:'subject',organization:null};
const answer={schema_version:1,state:'succeeded',revision:1,subject_id:'subject',organization_id:null};
const signal=()=>new AbortController().signal;
beforeEach(()=>{request.mockReset();request.mockResolvedValue(answer);});
it('is a private read: asked only when the page opens, always asked again, and scoped to the access',async()=>{
 const read=recipientRead(scope);
 expect(read.warm).toBe('open-only');
 expect(read.fresh).toBe(0);
 expect(read.key).toEqual(['payout-recipients-v1','access-one','subject',null]);
 expect(recipientRead({...scope,owner:'access-two'}).key).not.toEqual(read.key);
 expect(recipientRead({...scope,organization:'business'}).key).not.toEqual(read.key);
 const aborted=signal();
 expect(await read.ask(aborted)).toEqual(answer);
 expect(request).toHaveBeenCalledWith('/api/web/v1/orders/v1/payout-recipients',{signal:aborted,accessFingerprint:'access-one'});
});
it('keeps a denial as an answer and rejects answers for another subject or organization',async()=>{
 const denial={...answer,state:'denied',code:'access_denied'};
 request.mockResolvedValueOnce(denial);
 expect(await recipientRead(scope).ask(signal())).toEqual(denial);
 for(const wrong of [{...answer,subject_id:'other'},{...answer,organization_id:'business'},{...answer,schema_version:2},{...answer,revision:-1},{...answer,state:'paid'}]){
  request.mockResolvedValueOnce(wrong);
  await expect(recipientRead(scope).ask(signal())).rejects.toThrow('invalid_recipient_response');
 }
});
