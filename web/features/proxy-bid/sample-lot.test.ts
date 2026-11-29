import {describe,expect,it,vi} from 'vitest';
vi.mock('./session',()=>({useBuyerSession:vi.fn(),authenticatedRequest:vi.fn(),refreshSession:vi.fn(),signInHref:vi.fn()}));
import {ApiError} from '@/lib/api/client';
import {sendFailure} from './proxy-bid';
import en from './en.json';
import ar from './ar.json';
describe('private maximum on a sample listing',()=>{
  it('explains in English and Arabic that a sample listing takes bids from sample bidders only',()=>{
    const state=sendFailure(new ApiError(403,'sample_lot_reserved','request-1'));
    expect(state).toBe('sampleReserved');
    expect((en as Record<string,string>)[state]).toBe('This is a sample listing. Bids on it are open to sample bidders only, so your maximum was not set.');
    expect((ar as Record<string,string>)[state]).toBe('هذا إعلان تجريبي. المزايدة عليه متاحة للمزايدين التجريبيين فقط، لذلك لم يُعتمد حدّك الأقصى.');
  });
  it.each([
    [new ApiError(409,'stale_revision','request-2'),'stale'],
    [new ApiError(412,'precondition_failed','request-3'),'stale'],
    [new ApiError(403,'forbidden','request-4'),'denied'],
    [new ApiError(422,'invalid','request-5'),'denied'],
    [new ApiError(503,'unavailable','request-6'),'uncertain'],
    [new TypeError('network'),'uncertain'],
  ])('keeps every other answer as it was: %s',(error,want)=>expect(sendFailure(error)).toBe(want));
});
