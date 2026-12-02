import { beforeEach, describe, expect, it, vi } from 'vitest';
const { invoke, access } = vi.hoisted(() => ({ invoke: vi.fn(), access: vi.fn() }));
vi.mock('@/lib/api/client', () => ({
  request: invoke,
  ApiError: class ApiError extends Error { constructor(public status:number,public code:string,public requestId:string) { super(code); } }
}));
vi.mock('@/shell/private-state', () => ({ setAccessContext: access }));
const sample = { access_token:'memory-only',token_type:'Bearer' as const,expires_in:300,account:{id:'subject',email:'demo@example.test',display_name:'Demo'},principal:{actor:{subject_id:'subject',session_id:'lineage',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'one-way-fingerprint' };
function deferred<T>() { let resolve!:(value:T)=>void; const promise=new Promise<T>(accept=>{resolve=accept;});return {promise,resolve}; }
beforeEach(() => { vi.resetModules();invoke.mockReset();access.mockReset();vi.stubGlobal('BroadcastChannel',undefined);vi.stubGlobal('navigator',{ locks:{ request:(_name:string,callback:()=>unknown)=>Promise.resolve(callback()) } }); });

describe('safe intended destination',()=>{
  it('preserves owned localized route/query and rejects external or ambiguous paths',async()=>{
    const {safeReturnPath,signInHref}=await import('./session');
    for(const bad of ['https://evil.test','//evil.test','/\\evil.test','/admin','/watches/../../operations/dashboard','/watches/%2e%2e/%2e%2e/operations','/watches/%5cevil','/account#secret','/api/web/v1/identity','javascript:alert(1)'])expect(safeReturnPath(bad)).toBe('/account');
    expect(safeReturnPath('/ar/watches/sample?mode=auction')).toBe('/watches/sample?mode=auction');
    for(const page of ['/help','/about','/sell','/settings','/auction-policy?listing_id=sample','/offers'])expect(safeReturnPath('/en'+page)).toBe(page);
    expect(signInHref('/buyer','ar')).toBe('/ar/account?next=%2Fbuyer');
    for(const care of ['/care/cleaning','/care/fit','/care/reduction','/care/enlargement'])expect(safeReturnPath(`/en${care}`)).toBe(care);
    expect(safeReturnPath('/careers')).toBe('/account');
    expect(signInHref('/operations/verification','ar')).toBe('/ar/account?next=%2Foperations%2Fverification');
    expect(safeReturnPath('/watches/%2e%2e/operations/dashboard')).toBe('/account');
    expect(safeReturnPath('/ar/offers?listing=sample')).toBe('/offers?listing=sample');
    expect(safeReturnPath('/brand-quotes?organization_id=sample')).toBe('/brand-quotes?organization_id=sample');
    expect(safeReturnPath('/repair-quotes')).toBe('/repair-quotes');
    for(const below of ['/offers/anything','/brand-quotes/anything','/repair-quotes/anything','/reviews/anything'])expect(safeReturnPath(below)).toBe('/account');
    expect(safeReturnPath('/ar/seller/payouts?organization_id=sample')).toBe('/seller/payouts?organization_id=sample');
    for(const below of ['/receipts/anything','/refunds/anything','/seller/payouts/anything'])expect(safeReturnPath(below)).toBe('/account');
    expect(safeReturnPath('/ar/operations/brand-grants')).toBe('/operations/brand-grants');
    expect(safeReturnPath('/operations/brand-grants/anything'),'the page has nothing below it to return to').toBe('/account');
    expect(safeReturnPath('/ar/seller/withdrawals?listing=sample&organization_id=sample')).toBe('/seller/withdrawals?listing=sample&organization_id=sample');
    expect(safeReturnPath('/seller/lifecycle?organization_id=sample')).toBe('/seller/lifecycle?organization_id=sample');
    for(const below of ['/seller/withdrawals/anything','/seller/lifecycle/anything'])expect(safeReturnPath(below)).toBe('/account');
    expect(safeReturnPath('/ar/receipts?organization_id=sample')).toBe('/receipts?organization_id=sample');
    expect(signInHref('/reviews','ar')).toBe('/ar/account?next=%2Freviews');
  });
});
it('coalesces refresh and retains credentials only in module memory',async()=>{
  const api=await import('./session');const pending=deferred<typeof sample>();invoke.mockReturnValue(pending.promise);
  const one=api.refreshSession(),two=api.refreshSession();expect(invoke).toHaveBeenCalledTimes(1);
  pending.resolve(sample);expect(await one).toEqual(sample);expect(await two).toEqual(sample);
  expect(access).toHaveBeenLastCalledWith('one-way-fingerprint',['buyer']);
});
it('restores a guest with no session as signed out, not as an error',async()=>{
  const api=await import('./session');
  invoke.mockResolvedValueOnce(null);
  await expect(api.refreshSession({quiet:true})).resolves.toBeNull();
  expect(api.sessionRestoreState()).toBe('signed-out');
  expect(access).toHaveBeenLastCalledWith(null,undefined);
  expect(invoke).toHaveBeenCalledTimes(1);
});
it('keeps an unavailable restore on screen while a later screen retries quietly',async()=>{
  const api=await import('./session');const {ApiError}=await import('@/lib/api/client');
  invoke.mockRejectedValueOnce(new ApiError(503,'unavailable',''));
  await expect(api.refreshSession()).rejects.toBeTruthy();expect(api.sessionRestoreState()).toBe('unavailable');
  const quiet=deferred<typeof sample>();invoke.mockReturnValueOnce(quiet.promise);
  const background=api.refreshSession({quiet:true});expect(api.sessionRestoreState()).toBe('unavailable');
  quiet.resolve(sample);await background;expect(api.sessionRestoreState()).toBe('authenticated');
});
it('tries an unavailable restore again by itself when the connection returns',async()=>{
  const network=new EventTarget();vi.stubGlobal('window',network);
  try {
    const api=await import('./session');const {ApiError}=await import('@/lib/api/client');
    invoke.mockRejectedValueOnce(new ApiError(503,'unavailable',''));
    await expect(api.refreshSession({quiet:true})).rejects.toBeTruthy();expect(api.sessionRestoreState()).toBe('unavailable');
    invoke.mockResolvedValueOnce(null);
    network.dispatchEvent(new Event('online'));
    await vi.waitFor(()=>expect(api.sessionRestoreState()).toBe('signed-out'));
    expect(invoke).toHaveBeenCalledTimes(2);
    network.dispatchEvent(new Event('online'));
    expect(invoke).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllGlobals(); }
});
it('shows the restore starting again on an explicit retry',async()=>{
  const api=await import('./session');const {ApiError}=await import('@/lib/api/client');
  invoke.mockRejectedValueOnce(new ApiError(503,'unavailable',''));
  await expect(api.refreshSession()).rejects.toBeTruthy();
  const retry=deferred<typeof sample>();invoke.mockReturnValueOnce(retry.promise);
  const again=api.refreshSession();expect(api.sessionRestoreState()).toBe('restoring');
  retry.resolve(sample);await again;expect(api.sessionRestoreState()).toBe('authenticated');
});
it('fences late refresh publication after logout and revokes after cookie rotation',async()=>{
  const api=await import('./session');const pending=deferred<typeof sample>();
  invoke.mockImplementation((path:string)=>path.endsWith('/refresh')?pending.promise:Promise.resolve({signed_out:true}));
  const refresh=api.refreshSession();const logout=api.signOut();pending.resolve(sample);
  await refresh;await logout;
  expect(access).toHaveBeenLastCalledWith(null,undefined);
  expect(access.mock.calls.some(call=>call[0]===sample.access_fingerprint)).toBe(false);
  expect(invoke.mock.calls.map(call=>call[0])).toEqual(['/api/web/v1/identity/v1/accounts/refresh','/api/web/v1/identity/v1/accounts/logout']);
});
it('serializes login after a pending refresh and publishes only the new account',async()=>{
  const api=await import('./session');const pending=deferred<typeof sample>();
  const newer={...sample,access_fingerprint:'new-account'};
  invoke.mockImplementation((path:string)=>path.endsWith('/refresh')?pending.promise:Promise.resolve(newer));
  const refresh=api.refreshSession();
  const login=api.beginSession('login','{}','login-operation');
  expect(invoke).toHaveBeenCalledTimes(1);pending.resolve(sample);
  await refresh;expect(await login).toEqual(newer);
  expect(access.mock.calls.some(call=>call[0]===sample.access_fingerprint)).toBe(false);
  expect(access).toHaveBeenLastCalledWith('new-account',['buyer']);
});
it('fences a pending login before server logout',async()=>{
  const api=await import('./session');const pending=deferred<typeof sample>();
  invoke.mockImplementation((path:string)=>path.endsWith('/login')?pending.promise:Promise.resolve({signed_out:true}));
  const login=api.beginSession('login','{}','login-operation');
  await Promise.resolve();await Promise.resolve();
  const logout=api.signOut();pending.resolve(sample);
  await expect(login).rejects.toMatchObject({code:'session_changed'});await logout;
  expect(access.mock.calls.some(call=>call[0]===sample.access_fingerprint)).toBe(false);
});
it('never sends an old form payload under a newly signed-in account',async()=>{
  const api=await import('./session');api.acceptSession({...sample,access_fingerprint:'new-owner'});
  await expect(api.authenticatedRequest('/api/web/v1/identity/v1/private-seller/applications',{
    method:'POST',accessFingerprint:sample.access_fingerprint,body:'private old-owner evidence'
  })).rejects.toMatchObject({status:401});
  expect(invoke).not.toHaveBeenCalled();
});
it('rejects a late private response after identity changes',async()=>{
  const api=await import('./session');api.acceptSession(sample);
  const pending=deferred<{private:string}>();invoke.mockReturnValue(pending.promise);
  const read=api.authenticatedRequest('/api/web/v1/orders/v1/mine');
  api.acceptSession({...sample,access_fingerprint:'different-account'});
  pending.resolve({private:'prior-account-row'});
  await expect(read).rejects.toMatchObject({status:401});
});
