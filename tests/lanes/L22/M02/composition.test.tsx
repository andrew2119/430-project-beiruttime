import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { LocaleContext } from '../../../../web/shell/locale-context';
import Page from '../../../../web/app/(saved)/saved/page';
import registration from '../../../../web/registrations/L22';
import { copy } from '../../../../web/features/saved-watches/copy';
vi.mock('@/features/identity/session',()=>({useSession:()=>null,useSessionState:()=>'signed-out',authenticatedRequest:vi.fn(),signInHref:(next:string,locale:string)=>`/${locale}/account?next=${encodeURIComponent(next)}`}));
vi.mock('@/features/saved-watches/tabs',()=>({SavedTabs:()=>null}));

describe('saved page',()=>{
  it.each(['en','ar'] as const)('offers a sign-in that returns to saved watches in %s',locale=>{
    const html=renderToStaticMarkup(<LocaleContext value={locale}><Page/></LocaleContext>);
    expect(html).toContain(copy[locale].signInAction);
    expect(html).toContain(`/${locale}/account?next=%2Fsaved`);
    expect(html).not.toContain('<input');
  });
  it('is reachable from one buyer navigation entry, three addresses and a card on the watch page',()=>{
    expect(registration.routes.map(route=>route.path)).toEqual(['/saved','/saved-searches','/following']);
    expect(registration.navigation.map(entry=>[entry.id,entry.href,entry.roles])).toEqual([['saved-watches','/saved',['buyer']]]);
    expect(registration.slots.map(slot=>[slot.id,slot.target])).toEqual([['saved-watches','watch.detail']]);
  });
  it('lets sign-in return to the three buyer pages and to nothing beneath them',async()=>{
    const {safeReturnPath}=await vi.importActual<typeof import('../../../../web/features/identity/session')>('@/features/identity/session');
    for(const path of ['/saved','/saved-searches','/following']) {
      expect(safeReturnPath(path)).toBe(path);
      expect(safeReturnPath(`/ar${path}?page=1`)).toBe(`${path}?page=1`);
      expect(safeReturnPath(`${path}/other`)).toBe('/account');
    }
    expect(registration.routes.every(route=>route.roles?.join()==='buyer')).toBe(true);
  });
  it('lists every fixed service path above the path that takes an id',()=>{
    const paths=registration.gateway.map(entry=>`${entry.methods[0]} ${entry.path}`);
    expect(paths.indexOf('GET /v1/saved-watches/alerts')).toBeLessThan(paths.indexOf('GET /v1/saved-watches/:id'));
    expect(registration.gateway.every(entry=>entry.service==='communications' && entry.roles.join()==='buyer')).toBe(true);
  });
});
