import { describe, expect, it, vi } from 'vitest';
const request = vi.hoisted(() => vi.fn());
vi.mock('@/features/identity/session', () => ({ authenticatedRequest: request }));
import { jobsRead, lookupOperation, submit } from '../../../../web/features/brand-assessment/api';

describe('Pending operation recovery', () => {
  it('reads the exact retained reference without submitting a command', async () => {
    const retained = { operation_id: 'same/reference', state: 'correction_pending' };
    request.mockResolvedValue(retained);
    expect(await lookupOperation('org/one', 'request/one', retained.operation_id)).toBe(retained);
    expect(request).toHaveBeenCalledExactlyOnceWith(
      '/api/web/v1/service-operations/v1/brand-assessments/request%2Fone/operations/same%2Freference?organization_id=org%2Fone');
  });
});

describe('Business scope on every call', () => {
  it('names the selected business on commands', async () => {
    request.mockReset(); request.mockResolvedValue({});
    await submit({ subject_id: 'request', organization_id: 'brand one' } as never);
    expect(request.mock.calls[0][0]).toBe('/api/web/v1/service-operations/v1/brand-assessments/request/commands?organization_id=brand%20one');
    expect(request.mock.calls[0][1].method).toBe('POST');
  });
  it('reads one business jobs page with its cursor and access fingerprint', async () => {
    request.mockReset(); request.mockResolvedValue({ items: [], next_cursor: null, kinds: [] });
    const signal = new AbortController().signal;
    expect(jobsRead('scope-1', 'brand', null).key).toEqual(['business-jobs.v1', 'scope-1', 'brand', '']);
    expect(jobsRead('scope-1', 'brand', 'next/page').key).not.toEqual(jobsRead('scope-2', 'brand', 'next/page').key);
    await jobsRead('scope-1', 'brand', 'next/page').ask(signal);
    expect(request).toHaveBeenCalledExactlyOnceWith('/api/web/v1/service-operations/v1/business-jobs?organization_id=brand&cursor=next%2Fpage',
      { signal, accessFingerprint: 'scope-1' });
  });
});
