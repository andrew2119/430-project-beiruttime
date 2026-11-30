import { Children, isValidElement, type ReactElement } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import { Button, CardHead, State, Switch } from '@beirut-time/ui/foundation';
import type { Session } from '../../../../packages/contracts-identity/accounts';
import FollowingPage, { Following } from '../../../../web/features/seller-follows/page';
import { ApiError } from '../../../../web/lib/api/client';
import { copy } from '../../../../web/features/seller-follows/copy';
const seller='00000000-0000-4000-8000-000000000003';
const hooks=vi.hoisted(()=>({slots:[] as unknown[],cursor:0,locale:'en' as 'en'|'ar',calls:[] as {path:string;body?:string}[],writeError:null as Error|null,readError:null as Error|null,name:'private-seller' as string|null,sessionState:'signed-out'}));
vi.mock('react',async()=>({...await vi.importActual<typeof import('react')>('react'),useEffect:(effect:()=>void)=>{effect();},useState:(initial:unknown)=>{const i=hooks.cursor++;if(!(i in hooks.slots))hooks.slots[i]=initial;return [hooks.slots[i],(value:unknown)=>{hooks.slots[i]=value;}];},useRef:(initial:unknown)=>{const i=hooks.cursor++;if(!(i in hooks.slots))hooks.slots[i]={current:initial};return hooks.slots[i];}}));
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn()})}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>hooks.locale}));
vi.mock('@/features/identity/session',()=>({useSession:()=>null,useSessionState:()=>hooks.sessionState,signInHref:(next:string,locale:string)=>`sign-in:${locale}:${next}`,authenticatedRequest:async(path:string,options?:{body?:string})=>{hooks.calls.push({path,body:options?.body});throw hooks.writeError??new Error('unavailable');}}));
// One row serves both reads: a followed seller and a publication notice from them.
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({data:{items:[{seller_id:'00000000-0000-4000-8000-000000000003',name:hooks.name,kind:'dealer',following:true,alerts_enabled:true,revision:1,notice_revision:1,read_at:null,cleared_at:null,id:'private-notice',title:'private-watch',occurred:'2026-11-17T00:00:00Z',sample:true}],total:1000},error:hooks.readError,isPending:false,isError:!!hooks.readError,refetch:vi.fn()})}));
type Node=ReactElement<Record<string,unknown>>;
function nodes(value:unknown):Node[]{if(!isValidElement(value))return [];const node=value as Node;return [node,...Children.toArray(node.props.children as never).flatMap(nodes)];}
const session={access_fingerprint:'scope',principal:{actor:{subject_id:'00000000-0000-4000-8000-000000000002',organization_id:null},roles:['buyer']}} as Session;
function draw(){hooks.cursor=0;return nodes(Following({session}));}
function button(view:Node[],label:string){return view.find(node=>node.type===Button&&node.props.children===label)!;}
function click(node:Node){(node.props.onClick as ()=>void)();}
const showsPrivate=(view:Node[])=>view.some(node=>node.props.name==='private-seller'||node.props.children==='private-watch');
const showsPending=(view:Node[])=>view.some(node=>node.type===State&&(node.props.title===copy.en.pending||node.props.title===copy.ar.pending));
beforeEach(()=>{hooks.slots=[];hooks.cursor=0;hooks.calls=[];hooks.locale='en';hooks.writeError=null;hooks.readError=null;hooks.name='private-seller';hooks.sessionState='signed-out';});

it('keeps the page and the exact pending change across a language change and repeats it on retry',async()=>{
  click(button(draw(),copy.en.next));
  (draw().find(node=>node.type===Switch)!.props.onCheckedChange as (value:boolean)=>void)(false);
  await vi.waitFor(()=>expect(showsPending(draw())).toBe(true));
  const payload=JSON.parse(hooks.calls[0].body!);
  expect(payload).toMatchObject({seller_id:seller,expected_revision:1,following:true,alerts_enabled:false});
  hooks.locale='ar';const view=draw();
  expect(view.find(node=>node.type===Switch)!.props.disabled).toBe(true);
  // The change reference stays out of the page.
  expect(view.some(node=>node.props.children===payload.operation_id)).toBe(false);
  expect(hooks.slots[0]).toBe(1);expect(hooks.calls).toHaveLength(1);
  click(button(view,copy.ar.retry));
  await vi.waitFor(()=>expect(hooks.calls).toHaveLength(2));
  expect(JSON.parse(hooks.calls[1].body!)).toEqual(payload);
});

it('provides complete matching recovery copy in both languages',()=>{
  expect(Object.keys(copy.ar).sort()).toEqual(Object.keys(copy.en).sort());
  expect(Object.values(copy.ar).every(Boolean)).toBe(true);
});

for(const status of [401,403]) {
  it(`latches a ${status} read denial through refresh, unavailable answers and language changes`,async()=>{
    click(button(draw(),copy.en.unfollow));
    await vi.waitFor(()=>expect(showsPending(draw())).toBe(true));
    hooks.readError=new ApiError(status,'denied','');draw();
    for(const locale of ['en','ar'] as const) {
      hooks.locale=locale;
      for(const error of [new ApiError(503,'unavailable',''),null]) {
        hooks.readError=error;const view=draw();
        expect(view.some(node=>node.type===Switch)).toBe(false);
        expect(showsPrivate(view)).toBe(false);expect(showsPending(view)).toBe(false);
        click(view.find(node=>node.type===Button)!);
        expect(draw().some(node=>node.type===Switch)).toBe(false);
      }
    }
    expect(hooks.slots[2]).toBe(null);expect(hooks.slots[4]).toBe(null);
  });

  it(`clears private content after a ${status} write denial and keeps it hidden`,async()=>{
    hooks.writeError=new ApiError(status,'denied','');
    expect(showsPrivate(draw())).toBe(true);
    click(button(draw(),copy.en.unfollow));
    await vi.waitFor(()=>expect(draw().some(node=>node.type===Switch)).toBe(false));
    for(const locale of ['en','ar'] as const) {
      hooks.locale=locale;const view=draw();
      expect(showsPrivate(view)).toBe(false);expect(showsPending(view)).toBe(false);
      click(view.find(node=>node.type===Button)!);
      expect(showsPrivate(draw())).toBe(false);
    }
    expect(hooks.calls).toHaveLength(1);
  });
}

for(const action of ['read','clear'] as const)it(`repeats the same notice ${action} command from either language`,async()=>{
  click(button(draw(),copy.en[action]));
  await vi.waitFor(()=>expect(showsPending(draw())).toBe(true));
  const command=JSON.parse(hooks.calls[0].body!);
  expect(command).toMatchObject({action,expected_revision:1,notice_id:'private-notice'});
  expect(hooks.calls[0].path.endsWith('/notices')).toBe(true);
  hooks.locale='ar';const view=draw();
  expect(button(view,copy.ar.read).props.disabled).toBe(true);expect(button(view,copy.ar.clear).props.disabled).toBe(true);
  click(button(view,copy.ar.retry));
  await vi.waitFor(()=>expect(hooks.calls).toHaveLength(2));
  expect(JSON.parse(hooks.calls[1].body!)).toEqual(command);
});

it('links a named seller to their page and offers no link when the business cannot be read',()=>{
  // The row hands the followed account to the link, which opens whichever seller page is published.
  const link=()=>draw().find(node=>node.props.seller===seller&&node.props.label===copy.en.view);
  expect(link()).toBeDefined();
  hooks.name=null;
  expect(link()).toBeUndefined();
  expect(draw().some(node=>node.type===CardHead&&node.props.title===copy.en.unnamed)).toBe(true);
});

for(const locale of ['en','ar'] as const)it(`offers sign-in that returns to the following list in ${locale}`,()=>{
  hooks.locale=locale;
  const signedOut=nodes(FollowingPage());
  expect(signedOut.some(node=>node.props.href===`sign-in:${locale}:/following`)).toBe(true);
  expect(signedOut.some(node=>node.type===Switch)).toBe(false);
});
