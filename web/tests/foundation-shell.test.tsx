import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import type { NavEntry } from '../registry-types';
import { ShellBoundary } from '../shell/shell-boundary';
import { ThemeProvider } from '../shell/theme-provider';
import { ComponentBoard } from '../internal/components/client';
import { PageFrame, PageHeader, PageLoading } from '../shell/foundation/page';
import { shellForPath, usesFoundationShell, shellPath, pageOwnsToasts } from '../shell/foundation/path';
import { AboutPage } from '../shell/foundation/about';
import { SettingsPage } from '../shell/settings';
import { LocaleContext } from '../shell/locale-context';
import { StartingPage } from '../internal/page/view';
import { demoAnswer } from '../internal/page/demo-data';
import { TEXT } from './fixtures/worst-case';
import type { PrivateApplication, Session } from '@contracts/contracts-identity/accounts';
import { LANDING_PAGES, landingFor, needsApplicantRead, type ApplicantAnswer } from '../shell/foundation/landing';
import { ShellDock } from '../shell/foundation/navigation';
import { Brand, brandClickHeld } from '../shell/brand';
const redirect = vi.hoisted(()=>vi.fn());
const router = vi.hoisted(()=>({prefetch:vi.fn(),replace:vi.fn(),push:vi.fn()}));
const state = vi.hoisted(()=>({client:false,path:'/en/internal/page',phone:false,locale:'en' as 'en'|'ar',answer:undefined as unknown,readError:null as unknown,isFetching:false,isError:false,session:null as unknown,sessionState:'restoring' as string,effects:false,reads:[] as unknown[],cookies:[] as string[],fetchSite:''}));
vi.mock('react',async()=>{const real = await vi.importActual<typeof import('react')>('react');return {...real,useSyncExternalStore:(subscribe:unknown,get:()=>unknown,server:()=>unknown)=>state.client ? get() : server(),
  // Server rendering never runs effects; a test that needs one to run turns this on for a lone component.
  useEffect:(effect:()=>void,deps?:unknown[])=>{if (state.effects) {effect();return;}return real.useEffect(effect,deps);}};});
vi.mock('next/navigation',()=>({redirect,usePathname:()=>state.path.split('?')[0],useSearchParams:()=>new URLSearchParams(state.path.split('?')[1] ?? ''),useRouter:()=>router}));
vi.mock('next/link',()=>({default:({href,children,prefetch,...props}:Record<string,unknown>)=>{void prefetch;return <a href={String(href)} {...props}>{children as never}</a>;},useLinkStatus:()=>({pending:false})}));
vi.mock('next/dynamic',()=>({default:()=>()=>null}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:null,roles:['public']})}));
vi.mock('@/features/identity/session',()=>({useSession:()=>state.session,useSessionState:()=>state.sessionState,refreshSession:vi.fn(),signOut:vi.fn(),authenticatedRequest:vi.fn()}));
vi.mock('@beirut-time/ui/foundation',async()=>({...await vi.importActual('@beirut-time/ui/foundation'),Toaster:()=> <div data-toast-outlet=""/>}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:(read:unknown)=>{state.reads.push(read);return {data:state.answer,error:state.readError,isFetching:state.isFetching,isError:state.isError,refetch:vi.fn()};}}));
vi.mock('@/shell/locale',()=>({getLocale:async()=>state.locale,getPublicPath:async()=>state.path}));
vi.mock('@/shell/install-prompt-provider',()=>({useInstallPrompt:()=>({canInstall:false,isStandalone:false,isIOS:false})}));
vi.mock('@/registry-loader',()=>({navigation:[]}));
vi.mock('next/headers',()=>({cookies:async()=>({get:(name:string)=>state.cookies.includes(name) ? {name,value:'kept'} : undefined}),headers:async()=>new Headers(state.fetchSite ? {'sec-fetch-site':state.fetchSite} : {})}));
vi.mock('next/font/local',()=>({default:({variable}:{variable:string})=>({variable:variable.replaceAll('-','')})}));
const entries:NavEntry[] = [{id:'home',href:'',label:{en:'Marketplace',ar:'السوق'},order:0,area:'storefront',roles:['public']},{id:'seller-listings',href:'/seller/listings',label:{en:'Selling',ar:'البيع'},order:1,area:'seller',roles:['private_seller']}];
function person(roles:string[],grants:{organization_id:string;roles:string[]}[]=[]):Session {
  return {access_token:'token',token_type:'Bearer',expires_in:60,account:{id:'account',email:'person@example.test',display_name:'Person'},access_fingerprint:'access',
    principal:{actor:{subject_id:'subject',session_id:'session',organization_id:null},roles:['buyer',...roles,...grants.flatMap(grant=>grant.roles)],permissions:[],organizations:grants.map(grant=>grant.organization_id),organization_grants:grants.map(grant=>({...grant,permissions:[]}))}};
}
function show(serverPath:string,children:React.ReactNode=<h1>Page</h1>) {return renderToStaticMarkup(<ThemeProvider initialTheme="light"><ShellBoundary serverPath={serverPath} locale={state.locale} entries={entries}><LocaleContext value={state.locale}>{children}</LocaleContext></ShellBoundary></ThemeProvider>);}
beforeEach(()=>{state.client=false;state.phone=false;state.path='/en/internal/page';state.locale='en';state.answer=undefined;state.readError=null;state.isFetching=false;state.isError=false;state.session=null;state.sessionState='restoring';state.effects=false;state.reads=[];state.cookies=[];state.fetchSite='';router.replace.mockClear();router.push.mockClear();vi.stubGlobal('window',{matchMedia:()=>({matches:state.phone})});vi.stubGlobal('navigator',{onLine:true});});
afterEach(()=>vi.unstubAllGlobals());
describe('exclusive shell owner under bounded server/client snapshots, not a browser hydration proof',()=>{
  it('trusted direct loads select exactly one main/nav/outlet; no first-frame blank shell',()=>{
    for (const path of ['/internal/page','/ar/internal/page','/internal/components']) {const html = show(path);expect(html.match(/<main\b/g)).toHaveLength(1);expect(html).toContain('class="bt-shell"');expect(html).toContain('class="pg-tray bt-shell-content"');expect(html).not.toContain('data-family="legacy"');expect(html).toContain('Restoring your session');if (path !== '/internal/components') expect(html.match(/data-toast-outlet/g)).toHaveLength(1);}
    state.path='/en/internal/page';const old = show('/watches');expect(old.match(/<main\b/g)).toHaveLength(1);expect(old).not.toContain('data-family="legacy"');expect(old).toContain('class="bt-shell"');
  });
  it('committed client crossings in both directions override a persistent root request snapshot',()=>{
    state.client=true;state.path='/ar/internal/page';expect(show('/watches')).toContain('class="bt-shell"');state.path='/en/watches';expect(show('/internal/page')).toContain('class="bt-shell"');
    for (const server of ['/watches','/internal/page']) for (const committed of ['/en/watches','/ar/internal/page']) {state.path=committed;const html=show(server);expect(html.match(/<main\b/g)).toHaveLength(1);expect(html.match(/data-toast-outlet/g)).toHaveLength(1);}
    expect(usesFoundationShell('/watches')).toBe(true);expect(shellForPath('/watches',null)).toBe('foundation');expect(shellPath('/ar/internal/page')).toBe(shellPath('/internal/page'));
  });
  it('the actual accepted board supplies the sole canonical outlet while adopting the new shell',()=>{
    for (const locale of ['en','ar'] as const) {state.locale=locale;const html=show('/internal/components',<ComponentBoard initialMode="one" initialLocale={locale}/>);expect(html.match(/data-toast-outlet/g)).toHaveLength(1);expect(html.match(/<main\b/g)).toHaveLength(1);expect(html.match(/<h1\b/g)).toHaveLength(1);expect(html).toContain('bt-board');}
    expect(pageOwnsToasts('/ar/internal/components')).toBe(true);expect(pageOwnsToasts('/internal/components/other')).toBe(false);
  });
  it('one navigation/profile is composed at a time; the phone trigger is not a nested button',()=>{
    const desktop=show('/internal/page');expect(desktop.match(/class="bt-shell-navigation"/g)).toHaveLength(1);expect(desktop).not.toContain('Selling');
    state.client=true;state.phone=true;const phone=show('/internal/page');expect(phone).not.toContain('class="bt-shell-rail"');expect(phone).toContain('aria-label="Open navigation"');expect(phone).not.toMatch(/<button[^>]*><span[^>]*><button/);
  });
  it('public pages resolve their copy and links from the current language under one shared frame',()=>{
    for (const locale of ['en','ar'] as const) {
      state.locale=locale;
      for (const [path,page,title] of [
        ['/about',<AboutPage key="about"/>,locale === 'ar' ? 'بيروت' : ''],
        ['/settings',<SettingsPage key="settings"/>,locale === 'ar' ? 'الإعدادات' : 'Settings'],
      ] as const) {
        const html=show(path,page);
        expect(html.match(/<main\b/g)).toHaveLength(1);
        expect(html.match(/<h1\b/g)).toHaveLength(1);
        expect(html.match(/data-toast-outlet/g)).toHaveLength(1);
        expect(html).toContain('bt-page-header hx-wrap hx-sys hx-onpage');expect(html).toContain('hx-head');expect(html).toContain('hx-titlerow');expect(html).toContain(title);
        expect(html).not.toContain(`href="/${locale === 'en' ? 'ar' : 'en'}/account"`);
        if (path === '/about') expect(html).toContain(`href="/${locale}"`);
        if (path === '/settings') {expect(html).toContain('id="settings-language"');expect(html).toContain('bt-segmented');expect(html).not.toContain('proto-set-');expect(html).toContain('bt-settings-index');expect(html).toContain('bt-settings-tabs');expect(html).toContain(`role="radiogroup" aria-label="${locale === 'ar' ? 'أقسام الإعدادات' : 'Settings sections'}"`);expect(html).toMatch(new RegExp(`aria-checked="true"[^>]*>(?:(?!</button>).)*>${locale === 'ar' ? 'الملف الشخصي' : 'Profile'}<`));expect(html).toContain('bt-settings-shot');}
      }
    }
  });
  it('all frame states use the real shared composition with whole words, counts and labeled shapes',()=>{
    const html=renderToStaticMarkup(<PageFrame><PageHeader title={'نور '.repeat(100)} lead="Long content" count="١٠٤٬٢٣٣٬٩١٨" actions={<button type="button">A whole action</button>}/></PageFrame>);expect(html.match(/<h1\b/g)).toHaveLength(1);expect(html).toContain('hx-title');expect(html).toContain('١٠٤٬٢٣٣٬٩١٨');expect(html).not.toContain('title=');const wait=renderToStaticMarkup(<PageLoading label="Loading page"/>);expect(wait).toContain('role="status"');expect(wait.match(/bt-row-skeleton"/g)).toHaveLength(3);
  });
  it('actual starting page keeps retained/empty data visible and only has shapes without an answer',()=>{
    const render=()=>show('/internal/page',<StartingPage locale={state.locale}/>);
    expect(render()).toContain('aria-label="Loading review records"');state.answer=demoAnswer({mode:'empty',page:0},1);let html=render();expect(html).toContain('No review records');expect(html).not.toContain('aria-label="Loading review records"');
    state.answer=demoAnswer({mode:'worst',page:0},2);state.isFetching=true;html=render();expect(html).toContain('Refreshing in the background');expect(html).toContain(TEXT.titleAtLimit);expect(html).not.toContain('aria-label="Loading review records"');state.isFetching=false;state.isError=true;expect(render()).toContain('The last answer is still shown');state.answer=undefined;expect(render()).toContain('Review records are unavailable');
  });
  it('the real page uses every data mode and either language, with native single-choice filtering and complete totals',()=>{
    for (const locale of ['en','ar'] as const) for (const mode of ['demo','worst','empty','one','thousand'] as const) {state.locale=locale;state.path=`/${locale}/internal/page?data=${mode}`;state.answer=demoAnswer({mode,page:0},1);const html=show('/internal/page',<StartingPage locale={locale}/>);expect(html).toContain(locale === 'ar' ? 'dir="rtl" lang="ar"' : 'dir="ltr" lang="en"');expect(html).toContain('role="radiogroup"');expect(html.match(/<h1\b/g)).toHaveLength(1);expect(html).not.toContain('aria-label="Loading review records"');if (mode === 'thousand') expect(html).toContain(locale === 'ar' ? '١٬٠٠٠' : '1,000');if (mode === 'one') expect(html).toContain(locale === 'ar' ? 'مثال واحد' : '1 example');if (mode === 'empty') expect(html).toContain(locale === 'ar' ? 'لا توجد سجلات للمراجعة' : 'No review records');}
  });
  it('navigation and both paging states use the destination recipe, and header tabs use the shared tab row',()=>{
    for (const locale of ['en','ar'] as const) {
      state.locale=locale;state.path=`/${locale}/internal/page?data=worst`;
      for (const page of [0,1]) {
        state.answer=demoAnswer({mode:'worst',page},1);
        const html=show('/internal/page',<StartingPage locale={locale}/>);
        const anchors=(source:string)=>source.match(/<a\b[^>]*>/g) ?? [];
        const navigation=html.match(/<nav class="bt-shell-navigation"[^>]*>(.*?)<\/nav>/)?.[1];
        const header=html.match(/<div class="hx-navrow"[^>]*>(.*?)<\/div>/)?.[1];
        const paging=html.match(/<div class="bt-page-tools"[^>]*>(.*?)<\/div>/)?.[1];
        expect(navigation).toBeDefined();expect(header).toBeDefined();expect(paging).toBeDefined();
        for (const [source,count] of [[navigation,2],[header,2],[paging,2]] as const) {
          const links=anchors(source ?? '');expect(links).toHaveLength(count);
          for (const link of links) {expect(link).toMatch(source === header ? /class="bt-segment-item"/ : /class="bt-destination bt-pressable"/);expect(link).not.toContain('style=');expect(link).toContain('href=');}
        }
        expect(navigation).toContain(`href="/${locale}/help"`);
        expect(anchors(paging ?? '').filter(link=>link.includes('aria-disabled="true"'))).toHaveLength(1);
      }
    }
  });
  it('no destination is the Dashboard, and the landing pages carry the names their sidebar entries register',async()=>{
    const {default:foundation}=await import('../registrations/L00');
    expect(foundation.navigation.some(entry=>entry.id === 'home' || entry.href === '')).toBe(false);
    expect(JSON.stringify(foundation.navigation)).not.toMatch(/Dashboard|لوحة التحكم/);
    const registered=(await Promise.all(['L03','L04','L06','L09'].map(lane=>import(`../registrations/${lane}.ts`)))).flatMap(module=>(module.default as {navigation:NavEntry[]}).navigation);
    for (const page of Object.values(LANDING_PAGES)) expect(registered.find(entry=>entry.href === page.path)?.label).toEqual(page.name);
  });
  it('the landing rule sends each kind of person to their own page, including when the applicant read fails',()=>{
    const application=(status:PrivateApplication['status']):ApplicantAnswer=>({application:{status} as PrivateApplication});
    const rows:[string,Session|null,ApplicantAnswer|undefined,string][] = [
      ['an operator',person(['operator']),undefined,'/operations/dashboard'],
      ['a dealer member',person(['dealer'],[{organization_id:'org-dealer',roles:['dealer']}]),undefined,'/seller/dashboard?organization_id=org-dealer'],
      ['a brand member',person(['brand'],[{organization_id:'org brand',roles:['brand']}]),undefined,'/seller/dashboard?organization_id=org%20brand'],
      ['a member of two businesses, in the first one the session carries',person(['dealer'],[{organization_id:'org-first',roles:['dealer']},{organization_id:'org-second',roles:['dealer']}]),undefined,'/seller/dashboard?organization_id=org-first'],
      ['an approved private seller',person(['private_seller']),undefined,'/seller/dashboard'],
      ['an applicant whose application is pending',person([]),application('pending'),'/seller/dashboard'],
      ['an applicant sent back for correction',person([]),application('correction'),'/seller/dashboard'],
      ['a rejected applicant',person([]),application('rejected'),'/buyer'],
      ['a suspended applicant',person([]),application('suspended'),'/buyer'],
      ['someone signed in who never applied',person([]),{application:null},'/buyer'],
      ['someone signed in whose applicant read failed',person([]),'failed','/buyer'],
      ['a guest',null,undefined,'/watches'],
    ];
    for (const [who,session,answer,path] of rows) expect(landingFor(session,answer)?.path,who).toBe(path);
    for (const roles of [['operator'],['dealer'],['brand'],['private_seller']]) {expect(needsApplicantRead(person(roles))).toBe(false);expect(landingFor(person(roles))).not.toBeNull();}
    expect(needsApplicantRead(null)).toBe(false);expect(needsApplicantRead(person([]))).toBe(true);expect(landingFor(person([]))).toBeNull();
  });
  it('the bare address shows the shared loading frame while the answer is pending, then replaces itself in the reader\'s language',async()=>{
    const {default:Home}=await import('../app/(home)/page');
    // A visit that carries a session: the server hands over to the browser's landing rule.
    state.cookies=['bt_refresh'];state.fetchSite='same-origin';
    const page=await Home();
    const land=(locale:'en'|'ar')=>{state.effects=true;state.reads=[];router.replace.mockClear();const html=renderToStaticMarkup(<LocaleContext value={locale}>{page}</LocaleContext>);state.effects=false;return html;};
    for (const locale of ['en','ar'] as const) {
      const frame=locale === 'ar' ? 'aria-label="جارٍ تحميل الصفحة"' : 'aria-label="Loading page"';
      state.session=null;state.sessionState='restoring';let html=land(locale);
      expect(html).toContain('class="bt-page bt-page-wait"');expect(html).toContain(frame);expect(router.replace).not.toHaveBeenCalled();
      state.session=person([]);state.sessionState='authenticated';state.answer=undefined;html=land(locale);
      expect(html).toContain(frame);expect(router.replace).not.toHaveBeenCalled();expect(state.reads.filter(Boolean)).toHaveLength(1);
      for (const [session,sessionState,answer,readError,path] of [
        [null,'signed-out',undefined,null,'/watches'],
        [null,'unavailable',undefined,null,'/watches'],
        [person(['operator']),'authenticated',undefined,null,'/operations/dashboard'],
        [person(['private_seller']),'authenticated',undefined,null,'/seller/dashboard'],
        [person([]),'authenticated',{application:{status:'pending'}},null,'/seller/dashboard'],
        [person([]),'authenticated',{application:null},null,'/buyer'],
        [person([]),'authenticated',undefined,new Error('read failed'),'/buyer'],
      ] as const) {
        state.session=session;state.sessionState=sessionState;state.answer=answer;state.readError=readError;html=land(locale);
        expect(html).toContain(frame);expect(router.replace).toHaveBeenCalledOnce();expect(router.replace).toHaveBeenCalledWith(`/${locale}${path}`);expect(router.push).not.toHaveBeenCalled();
        expect(state.reads.filter(Boolean)).toHaveLength(needsApplicantRead(session) ? 1 : 0);
      }
      state.readError=null;state.answer=undefined;
    }
    expect(redirect).not.toHaveBeenCalled();
  });
  it('the bare address redirects a guest to Watches on the server and leaves every other visit to the browser',async()=>{
    const {default:Home}=await import('../app/(home)/page');
    for (const locale of ['en','ar'] as const) for (const fetchSite of ['','none','same-origin','same-site']) {
      state.locale=locale;state.cookies=['bt-locale','bt-theme'];state.fetchSite=fetchSite;redirect.mockClear();
      await Home();expect(redirect,`${locale} ${fetchSite}`).toHaveBeenCalledOnce();expect(redirect).toHaveBeenCalledWith(`/${locale}/watches`);
    }
    for (const [cookies,fetchSite] of [[['bt_refresh'],'same-origin'],[['bt_refresh'],'none'],[[],'cross-site']] as const) {
      state.cookies=[...cookies];state.fetchSite=fetchSite;redirect.mockClear();
      await Home();expect(redirect,`${cookies} ${fetchSite}`).not.toHaveBeenCalled();
    }
  });
  it('the brand mark and the Settings back link open the person\'s landing page, named for the page it opens',()=>{
    const back={en:{'/watches':'Back to watches','/buyer':'Back to my buying','/seller/dashboard':'Back to seller workspace','/operations/dashboard':'Back to operations'},ar:{'/watches':'العودة إلى الساعات','/buyer':'العودة إلى مشترياتي','/seller/dashboard':'العودة إلى لوحة البائع','/operations/dashboard':'العودة إلى العمليات'}} as const;
    for (const locale of ['en','ar'] as const) {
      state.locale=locale;
      for (const [session,sessionState,answer,path] of [
        [null,'signed-out',undefined,'/watches'],
        [person([]),'authenticated',{application:null},'/buyer'],
        [person(['private_seller']),'authenticated',undefined,'/seller/dashboard'],
        [person(['operator']),'authenticated',undefined,'/operations/dashboard'],
      ] as const) {
        state.session=session;state.sessionState=sessionState;state.answer=answer;
        const brand=renderToStaticMarkup(<Brand locale={locale} label="Beirut Time"/>);
        expect(brand).toContain(`href="/${locale}${path}"`);expect(brand).toContain('class="bt-shell-brand bt-pressable"');
        const html=show('/settings',<SettingsPage/>);
        // The shell draws this same mark in the rail and the header.
        const marks=html.match(/<a [^>]*class="bt-shell-brand bt-pressable"[^>]*>/g) ?? [];
        expect(marks).toHaveLength(2);for (const mark of marks) expect(mark).toContain(`href="/${locale}${path}"`);
        // The back control shows the place and reads aloud as "Back to" that place.
        const backLink=html.match(/<a [^>]*class="hx-back bt-back-control bt-pressable"[^>]*>/)?.[0] ?? '';
        expect(backLink).toContain(`href="/${locale}${path}"`);expect(backLink).toContain(`aria-label="${back[locale][path]}"`);
        expect(html).not.toMatch(/Back to dashboard|لوحة التحكم/);
      }
      // Before the session answers neither link points at the bare address: the
      // mark holds a plain click for the answer, and the back link waits disabled.
      state.session=null;state.sessionState='restoring';state.answer=undefined;
      const pending=renderToStaticMarkup(<Brand locale={locale} label="Beirut Time"/>);
      expect(pending).toContain(`href="/${locale}/watches"`);expect(pending).not.toMatch(new RegExp(`href="/${locale}/?"`));
      const waiting=show('/settings',<SettingsPage/>).match(new RegExp(`<a [^>]*>(?:<[^>]+>)*${locale === 'ar' ? 'العودة' : 'Back'}<`))?.[0] ?? '';
      expect(waiting).toContain('aria-disabled="true"');expect(waiting).toContain(`href="/${locale}/watches"`);
    }
  });
  it('a plain click on the brand mark before the session answers waits for the person\'s landing',()=>{
    const press=(view:ReturnType<typeof Brand>,init:Partial<MouseEvent>={})=>{const event={button:0,metaKey:false,ctrlKey:false,shiftKey:false,altKey:false,preventDefault:vi.fn(),...init};(view.props as {onClick:(event:unknown)=>void}).onClick(event);return event;};
    state.session=null;state.sessionState='restoring';state.effects=true;state.path='/ar/settings';
    expect(press(Brand({locale:'ar',label:'Beirut Time'}),{metaKey:true}).preventDefault).not.toHaveBeenCalled();
    expect(press(Brand({locale:'ar',label:'Beirut Time'})).preventDefault).toHaveBeenCalledOnce();
    // The phone menu closes on this click and, seeing it held, hands focus back as on any close.
    expect(router.push).not.toHaveBeenCalled();expect(brandClickHeld()).toBe(true);
    state.session=person([]);state.sessionState='authenticated';state.answer={application:{status:'correction'}};
    renderToStaticMarkup(<Brand locale="ar" label="Beirut Time"/>);renderToStaticMarkup(<Brand locale="ar" label="Beirut Time"/>);
    expect(router.push).toHaveBeenCalledOnce();expect(router.push).toHaveBeenCalledWith('/ar/seller/dashboard');expect(brandClickHeld()).toBe(false);
    expect(press(Brand({locale:'ar',label:'Beirut Time'})).preventDefault).not.toHaveBeenCalled();
    // A click held on one page is dropped when the person goes to another page before the session answers.
    router.push.mockClear();state.session=null;state.sessionState='restoring';state.answer=undefined;state.path='/ar/settings';
    expect(press(Brand({locale:'ar',label:'Beirut Time'})).preventDefault).toHaveBeenCalledOnce();
    state.path='/ar/watches';state.session=person([]);state.sessionState='authenticated';state.answer={application:{status:'correction'}};
    renderToStaticMarkup(<Brand locale="ar" label="Beirut Time"/>);
    state.path='/ar/settings';renderToStaticMarkup(<Brand locale="ar" label="Beirut Time"/>);
    expect(router.push).not.toHaveBeenCalled();expect(brandClickHeld()).toBe(false);state.effects=false;
  });
  it('on the bare address the dock marks nothing, so no mark moves when the landing opens',()=>{
    const dock:NavEntry[]=[{id:'watches',href:'/watches',label:{en:'Watches',ar:'الساعات'},order:10,area:'storefront',roles:['public'],bottom:true},{id:'search',href:'/search',label:{en:'Search',ar:'البحث'},order:20,area:'storefront',roles:['public'],bottom:true}];
    const draw=(locale:'en'|'ar',path:string)=>renderToStaticMarkup(<ShellDock entries={dock} locale={locale} path={path} open={false} onMenu={()=>{}}/>);
    const marked=(html:string)=>({entry:html.includes('aria-current'),menu:html.includes('bt-shell-dock-menu-current'),icon:html.includes('data-active')});
    for (const locale of ['en','ar'] as const) {
      for (const bare of [`/${locale}`,`/${locale}/`]) expect(marked(draw(locale,bare)),bare).toEqual({entry:false,menu:false,icon:false});
      // Everywhere else the dock still marks the page's own entry, or Menu when the page has none.
      const watches=draw(locale,`/${locale}/watches`);expect(watches.match(/aria-current="page"/g)).toHaveLength(1);expect(watches).toContain(`href="/${locale}/watches" aria-current="page"`);expect(marked(watches).menu).toBe(false);
      expect(marked(draw(locale,`/${locale}/settings`))).toEqual({entry:false,menu:true,icon:true});
    }
  });
  it('the single intentional legacy-visible change is the bilingual default tab-title format',async()=>{
    const {generateMetadata}=await import('../app/layout');state.locale='en';expect((await generateMetadata()).title).toEqual({default:'Time well chosen · Beirut Time',template:'%s · Beirut Time'});state.locale='ar';expect((await generateMetadata()).title).toEqual({default:'للوقت حُسن الاختيار · بيروت تايم',template:'%s · بيروت تايم'});
  });
  it('source owners retain providers and language behavior; scoped imports, demand helper and timing stay singular',()=>{
    const layout=readFileSync(new URL('../app/layout.tsx',import.meta.url),'utf8'), shell=readFileSync(new URL('../shell/foundation/shell.tsx',import.meta.url),'utf8'), globals=readFileSync(new URL('../app/globals.css',import.meta.url),'utf8'), motion=readFileSync(new URL('../styles/bt-motion.css',import.meta.url),'utf8'), request=readFileSync(new URL('../lib/theme-request.ts',import.meta.url),'utf8');
    expect(layout).toContain('<FoundationProviders locale={locale}><ShellBoundary');expect(layout).not.toMatch(/key=\{/);expect(shell).not.toContain('Preferences');expect(shell).not.toContain('bt-locale');expect(globals.match(/bt-shell\.css/g)).toHaveLength(1);expect(motion.match(/--bt-motion-pending: 120ms/g)).toHaveLength(1);expect(request).toContain("import { changeTheme } from './theme-transition';");expect(request).not.toContain("import('./theme-transition')");
  });
});

it('canonical headers retain the shared sticky and measured responsive recipes',()=>{
  const read=(file:string)=>readFileSync(new URL(file,import.meta.url),'utf8');
  const header=read('../shell/foundation/page.tsx');
  expect(header).toContain('<StickyHeader wrap={wrap}/>');
  expect(header).toContain('useTitleFit(row)');
  expect(header).toContain('useHeaderTips(wrap)');
  for(const row of ['hx-zone','hx-head','hx-titlerow','hx-ident','hx-tblock','hx-titleline','hx-actions','hx-navrow']) expect(header).toContain(row);
  expect(read('../styles/page-header.css')).toContain('@container hx (max-width: 30rem)');
  expect(read('../styles/sticky.css')).toContain('position: sticky');
});
