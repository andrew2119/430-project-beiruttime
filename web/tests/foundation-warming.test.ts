import { expect, it, vi } from 'vitest';
import { foundationLinkFallback } from '../shell/foundation/page-registry';
import { matchRoute, pageFor, warmPageAnswers } from '../lib/page-speed/pages';
import { createReadScope } from '../lib/page-speed/scope';

it('the native fallback and the engine agree on the synthetic adoption boundary', () => {
  for (const address of ['/internal/components', '/ar/internal/page?data=one&page=0']) {
    expect(foundationLinkFallback(address)).toBe(true);expect(pageFor(address)).not.toBeNull();
  }
  for (const address of ['/en', '/about', '/ar/settings', '/questions', '/sellers/dealer', '/care/fit']) {
    expect(matchRoute(address)?.entry.mode).toBe('off');
    expect(foundationLinkFallback(address)).toBe(false);expect(pageFor(address)).toBeNull();
  }
  for (const address of ['/ar/inbox','/en/consent']) {
    expect(matchRoute(address)?.entry.mode).toBe('on-open');
    expect(foundationLinkFallback(address)).toBe(false);expect(pageFor(address)).toBeNull();
  }
  expect(matchRoute('/ar/sellers/123')?.params).toEqual({id: '123'});
});

it('a retired scope and a lost warm lease both stop reads after the lazy hop', async () => {
  const scope = createReadScope('before'), oldScope = createReadScope('after');
  const wasAllowed = vi.fn(() => true);
  const retired = warmPageAnswers('/en/internal/page?data=one', scope, wasAllowed);
  scope.clear();await retired;
  expect(wasAllowed).toHaveBeenCalledOnce();expect(scope.client.getQueryCache().getAll()).toHaveLength(0);
  const lostLease = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
  await warmPageAnswers('/en/internal/page?data=one', oldScope, lostLease);
  expect(lostLease).toHaveBeenCalledTimes(2);expect(oldScope.client.getQueryCache().getAll()).toHaveLength(0);
  oldScope.clear();
});
