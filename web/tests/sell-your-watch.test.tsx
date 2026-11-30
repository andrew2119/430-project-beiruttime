import {describe,expect,it,vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import type {Session} from '@contracts/contracts-identity/accounts';
import {LocaleContext} from '@/shell/locale-context';
import {safeReturnPath} from '@/features/identity/session';
import {nextStep} from '@/features/sell-your-watch/next-step';
import {currentRow,navigationGroups} from '@/shell/foundation/navigation';
import SellYourWatch from '@/features/sell-your-watch/view';

const state=vi.hoisted(()=>({session:'signed-out' as 'restoring'|'signed-out'|'authenticated'}));
vi.mock('@/features/identity/session',async()=>({...await vi.importActual<object>('@/features/identity/session'),useSession:()=>null,useSessionState:()=>state.session}));

const grant=(organization_id:string,permissions=['business.stock.write','identity.listings.publish'])=>({organization_id,roles:['dealer'],permissions});
function person(roles:string[],grants:ReturnType<typeof grant>[]=[]) {
  return {principal:{roles:['buyer',...roles],organization_grants:grants}} as unknown as Session;
}
const show=(locale:'en'|'ar')=>renderToStaticMarkup(<LocaleContext value={locale}><SellYourWatch/></LocaleContext>);

describe('Sell your watch',()=>{
  it('gives a guest the three steps and a sign-in that returns to the page',()=>{
    state.session='signed-out';
    for (const locale of ['en','ar'] as const) {
      const html=show(locale);
      expect(html.match(/<li>/g)).toHaveLength(3);
      expect(html).toContain(`href="/${locale}/account?next=%2Fsell"`);
    }
    expect(show('en')).toContain('there is no sign-up form on this site');
    expect(safeReturnPath('/sell')).toBe('/sell');
  });
  it('offers no action while the session is still answering',()=>{
    state.session='restoring';
    expect(show('en')).toContain('<li>');
    expect(show('en')).not.toMatch(/<(a|button)[\s>]/);
  });
  it('sends each signed-in person to where their selling continues',()=>{
    expect(nextStep(person([])).path).toBe('/seller/verification');
    expect(nextStep(person(['private_seller'])).path).toBe('/seller/listings');
    for (const roles of [['dealer'],['brand'],['dealer','private_seller']]) {
      expect(nextStep(person(roles,[grant('business')]))).toEqual({action:'stock',path:'/seller/listings?organization_id=business'});
    }
    const records=grant('records',['business.records.read']);
    expect(nextStep(person(['dealer'],[records,grant('business')])).path).toBe('/seller/listings?organization_id=business');
    expect(nextStep(person(['dealer'],[records])).path).toBe('/seller/verification');
    expect(nextStep(person(['dealer','private_seller'],[records])).path).toBe('/seller/listings');
    expect(nextStep(person(['dealer'],[grant('one'),grant('two')]))).toEqual({action:'stock',path:'/seller/listings'});
    expect(nextStep(person(['operator'])).path).toBe('/operations/dashboard');
  });
  it('puts the menu row in front of guests only and keeps one row current',()=>{
    const rows=(guest:boolean)=>navigationGroups([],['public'],'en',null,guest).flatMap(group=>group.rows);
    expect(rows(true).map(row=>row.href)).toEqual(['/sell','/help']);
    expect(rows(false).map(row=>row.href)).toEqual(['/help']);
    expect(currentRow(rows(true),'/en/sell')?.href).toBe('/sell');
    expect(currentRow([{href:'/seller/verification'}],'/en/sell')?.href).toBe('/seller/verification');
    expect(currentRow([{href:'/seller/verification'},{href:'/seller/listings'}],'/en/sell')?.href).toBe('/seller/listings');
    expect(currentRow([{href:'/seller/listings'},{href:'/operations/dashboard'}],'/en/sell')?.href).toBe('/operations/dashboard');
    expect(currentRow(rows(true),'/en/sellers/one')?.href).not.toBe('/sell');
  });
});
