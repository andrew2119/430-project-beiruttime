import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/client';
import { privateAnswer, sellerRead, workspaceAddress } from './reads';

describe('private answers',()=>{
  it.each([401,403])('replaces private data with an empty denial for %s',async status=>{
    const denied=await privateAnswer(async()=>{throw new ApiError(status,'forbidden','');});
    expect(denied).toEqual({state:'denied',status});
    expect(denied).not.toHaveProperty('value');
  });
  it('keeps a denial while a new authorization is unresolved',async()=>{
    let resolve!:(value:string)=>void;
    let cached=await privateAnswer<string>(async()=>{throw new ApiError(403,'forbidden','');});
    const retry=privateAnswer(()=>new Promise<string>(done=>{resolve=done;}));
    expect(cached).toEqual({state:'denied',status:403});
    resolve('current');cached=await retry;
    expect(cached).toEqual({state:'authorized',value:'current'});
  });
  it('does not turn outages into authorized answers',async()=>{
    await expect(privateAnswer(async()=>{throw new ApiError(503,'unavailable','');})).rejects.toMatchObject({status:503});
  });
  it('partitions read keys by access, organization, tab and independent cursors',()=>{
    const address=workspaceAddress('business','sold',{bids:'cursor'});
    expect(sellerRead('current',address).key).not.toEqual(sellerRead('revoked',address).key);
    expect(address).toContain('bids_cursor=cursor');
    expect(sellerRead('current',address).warm).toBe('open-only');
    expect(sellerRead('current',address).fresh).toBe(0);
  });
});
