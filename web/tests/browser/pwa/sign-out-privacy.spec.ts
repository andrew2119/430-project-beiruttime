import {expect,test,type BrowserContext,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';
import en from '../../../features/identity/en.json';
import ar from '../../../features/identity/ar.json';

/*
 * Signing out leaves nothing private behind in the browser: the page asks the
 * worker once to empty the public cache, revokes the session once, and drops
 * the saved drafts. The signed-out page shows at once, and a worker that never
 * answers holds the account page back for only a short, bounded wait.
 */

const api='/api/web/v1';
const BUYER='4e3d2c1b-0a9f-4e8d-9c7b-6a5f4e3d2c1b';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const CACHE='bt-public-v2';
type Hold={armed:boolean;waits:(()=>void)[]};

/** Signs the buyer in until they sign out; `hold` keeps the sign-out answer back until it is released. Returns the sign-outs sent and the release. */
async function serve(target:BrowserContext|Page,{hold=false}:{hold?:boolean}={}) {
  const logouts:string[]=[];let open=true,release=()=>{};
  const held=new Promise<void>(resolve=>{release=resolve;});
  await target.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    if(key===`POST ${api}/identity/v1/accounts/logout`){logouts.push(key);open=false;if(hold)await held;}
    const answer=key===`POST ${api}/identity/v1/accounts/refresh`?(open?{status:200,body:session}:{status:401,body:{error:{code:'unauthenticated',request_id:'sign-out-test'}}})
      :key===`POST ${api}/identity/v1/accounts/logout`?{status:200,body:{}}
      :key===`GET ${api}/identity/v1/private-seller/applications/me`?{status:200,body:{application:null}}
      :{status:503,body:{error:{code:'unavailable',request_id:'sign-out-test'}}};
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
  return {logouts,release};
}
const drafts=(page:Page)=>page.evaluate(()=>Object.keys(sessionStorage).filter(key=>key.startsWith('bt-draft:')));

test.describe('with the real worker',()=>{
  test.use({serviceWorkers:'allow'});
  for(const {locale,theme} of PREFERENCES){
    const t=locale==='ar'?ar:en;
    test(`signing out empties the public cache once and drops saved drafts in ${locale} ${theme}`,async({page,context,baseURL,browserName})=>{
      test.skip(browserName!=='chromium','the worker is driven through Chromium only');
      await chooseTheme(context,baseURL!,theme);const {logouts}=await serve(context);
      await context.addInitScript(()=>{
        const purges:unknown[]=[];(window as unknown as {purges:unknown[]}).purges=purges;
        const send=ServiceWorker.prototype.postMessage;
        ServiceWorker.prototype.postMessage=function(this:ServiceWorker,...args:Parameters<ServiceWorker['postMessage']>){if(args[0]==='PURGE_PUBLIC_CACHE')purges.push(args[0]);return send.apply(this,args as never);} as ServiceWorker['postMessage'];
      });
      await page.goto(`/${locale}/account`);
      await page.evaluate(async()=>{
        const workers=navigator.serviceWorker;await workers.ready;
        if(!workers.controller)await new Promise<void>(resolve=>workers.addEventListener('controllerchange',()=>resolve(),{once:true}));
      });
      await page.evaluate(async name=>{await (await caches.open(name)).put('/icons/bt-sample.png',new Response('sample'));sessionStorage.setItem('bt-draft:fingerprint-1:note','sample');},CACHE);
      // The signed-out page saves public files again, so the check follows the item saved before signing out.
      const kept=()=>page.evaluate(async name=>!!await caches.match('/icons/bt-sample.png',{cacheName:name}),CACHE);
      expect(await kept()).toBe(true);
      await page.locator('main').getByRole('button',{name:t.signout,exact:true}).click();
      await expect(page.locator('main').getByRole('radio',{name:t.signin,exact:true})).toBeVisible();
      await expect.poll(kept,{message:'the public cache is emptied'}).toBe(false);
      expect(await drafts(page),'no saved draft is left').toEqual([]);
      expect(await page.evaluate(()=>(window as unknown as {purges:unknown[]}).purges)).toHaveLength(1);
      expect(logouts).toHaveLength(1);
    });
  }
});

for(const {locale,theme} of PREFERENCES){
  const t=locale==='ar'?ar:en;
  test(`a worker that never answers does not hold back the signed-out page in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const {logouts,release}=await serve(page,{hold:true});
    await page.addInitScript(()=>{
      const purges:unknown[]=[];(window as unknown as {purges:unknown[]}).purges=purges;
      // The page's bounded wait for the silent worker is held until the test releases it, so the cleanup stays open.
      const hold:Hold={armed:false,waits:[]};(window as unknown as {hold:Hold}).hold=hold;
      const later=window.setTimeout.bind(window) as unknown as (run:()=>void,delay?:number,...rest:unknown[])=>number;
      window.setTimeout=((run:()=>void,delay?:number,...rest:unknown[])=>{if(hold.armed&&delay===400){hold.waits.push(run);return 0;}return later(run,delay,...rest);}) as unknown as typeof window.setTimeout;
      const silent={postMessage:(message:unknown)=>{purges.push(message);},addEventListener(){},removeEventListener(){}};
      Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{controller:silent,ready:new Promise(()=>{}),register:()=>new Promise(()=>{}),getRegistration:()=>Promise.resolve(undefined),getRegistrations:()=>Promise.resolve([]),addEventListener(){},removeEventListener(){}}});
    });
    await page.goto(`/${locale}/account`);
    await page.evaluate(()=>{sessionStorage.setItem('bt-draft:fingerprint-1:note','sample');(window as unknown as {hold:Hold}).hold.armed=true;});
    const main=page.locator('main');
    await main.getByRole('button',{name:t.signout,exact:true}).click();
    await expect(main.getByRole('radio',{name:t.signin,exact:true}),'signed out while the sign-out and the purge are both still open').toBeVisible();
    await expect.poll(()=>logouts.length,{message:'the sign-out is sent while the purge is still open'}).toBe(1);
    expect(await drafts(page)).toEqual([]);
    expect(await page.evaluate(()=>(window as unknown as {purges:unknown[]}).purges)).toEqual(['PURGE_PUBLIC_CACHE']);
    expect(await page.evaluate(()=>(window as unknown as {hold:Hold}).hold.waits.length),'the wait for the silent worker is bounded and still open').toBeGreaterThan(0);
    release();
    await page.evaluate(()=>{for(const run of (window as unknown as {hold:Hold}).hold.waits.splice(0))run();});
    await expect(main.getByRole('button',{name:t.signinSubmit,exact:true}),'the sign-in form is ready').toBeEnabled({timeout:5_000});
    expect(logouts).toHaveLength(1);
  });
}
