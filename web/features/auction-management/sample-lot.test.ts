import { describe, expect, it, vi } from 'vitest';
vi.mock('@/features/identity/session',()=>({authenticatedRequest:vi.fn()}));
import { ApiError } from '@/lib/api/client';
import { errorCopy } from './api';
import en from './en.json';
import ar from './ar.json';
describe('bid on a sample listing',()=>{
  it('explains in English and Arabic that a reserved listing takes bids from demonstration accounts only',()=>{
    const refusal=new ApiError(403,'sample_lot_reserved','request-1');
    expect(errorCopy(refusal,en)).toBe('This listing is reserved for demonstration accounts, so your bid was not placed.');
    expect(errorCopy(refusal,ar)).toBe('هذا الإعلان مخصص لحسابات العرض التوضيحي، لذلك لم تُقدَّم مزايدتك.');
  });
  it('keeps the general refusal wording for any other denied bid',()=>{
    expect(errorCopy(new ApiError(403,'forbidden','request-2'),en)).toBe(en.denied);
    expect(errorCopy(new ApiError(403,'forbidden','request-2'),ar)).toBe(ar.denied);
  });
});
