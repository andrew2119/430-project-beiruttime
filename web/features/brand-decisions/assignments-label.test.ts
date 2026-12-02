import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
import ar from './ar.json';

vi.mock('@/features/identity/session', () => ({ authenticatedRequest: vi.fn() }));
vi.mock('@/shell/access-context', () => ({ useAccessContext: () => ({ fingerprint: 'sample-brand', roles: ['brand'] }) }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => 'ar' }));
vi.mock('@/lib/page-speed/read', () => ({
  usePageRead: () => ({ refetch: vi.fn(), isPending: false, isFetching: false, error: new ApiError(409, 'refused', ''), data: undefined }),
}));
import Assignments from './assignments';

describe('the Arabic assignments panel', () => {
  it('words its reload button differently from the request card refresh button', () => {
    const html = renderToStaticMarkup(createElement(Assignments, { requestId: 'r1', organization: 'o1' }));
    const label = /bt-button-label">([^<>]+)</.exec(html)?.[1];
    expect(label).toBeTruthy();
    expect(label).not.toBe(ar.reload);
    expect(label).toBe('أعد التحميل');
  });
});
