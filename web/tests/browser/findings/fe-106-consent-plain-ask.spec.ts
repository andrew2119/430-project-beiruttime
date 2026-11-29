import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * Consent opens from the custom request it belongs to. It says in one sentence
 * what is shared, with which brand and why, and offers only "Agree" and
 * "Not now"; the person never types a reference. An answer moves focus to its
 * status, and without a request the page points back to the custom requests.
 */

// The promised wording, written out here so a changed catalog cannot move the expectation with it.
const en={before:'Share your identity evidence for your custom request to ',
  sentence:'Share your identity evidence for your custom request to Sample Atelier so the assigned reviewer can confirm who is asking. Nothing else is shared, and you can withdraw at any time.',
  agree:'Agree',notNow:'Not now',refusedBody:'Nothing is shared. A changed request asks you again.',openRequest:'Open its request',noRequestTitle:'Consent opens from a custom request.',
  openRequests:'Open your custom requests',fromRequest:'Give private consent for this request',withdraw:'Withdraw consent',withdrawn:'Withdrawn',
  readFailed:'Your consent details did not load.',tryShortly:'Try again in a moment.',demoNote:'Demo profile, not affiliated'};
const ar:typeof en={before:'شارك إثبات هويتك لطلب التخصيص لدى ',
  sentence:'شارك إثبات هويتك لطلب التخصيص لدى Sample Atelier ليتمكن المراجع المعيّن من التأكد من صاحب الطلب. لا يُشارك أي شيء آخر، ويمكنك سحب موافقتك في أي وقت.',
  agree:'أوافق',notNow:'ليس الآن',refusedBody:'لم يُشارك أي شيء. سيُطلب منك مجدداً إذا تغيّر الطلب.',openRequest:'افتح طلبه',noRequestTitle:'تُفتح الموافقة من طلب تخصيص.',
  openRequests:'افتح طلبات التخصيص',fromRequest:'امنح موافقتك الخاصة لهذا الطلب',withdraw:'سحب الموافقة',withdrawn:'سُحبت',
  readFailed:'لم يتم تحميل تفاصيل موافقتك.',tryShortly:'حاول مجدداً بعد قليل.',demoNote:'ملف تجريبي، بلا ارتباط رسمي'};

const api='/api/web/v1';
const BUYER='6c5b4a3d-2e1f-4b0a-9c8d-7e6f5a4b3c2d';
const REQUEST='0f8e1d3c-2b4a-4c6d-8e9f-a1b2c3d4e5f6',BRAND='6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const draft={id:REQUEST,revision:3,updated_at:'2026-11-27T09:00:00Z',status:'draft',approved:false,payment_authority:false,submitted_request_id:null,brand_id:BRAND,kind:'customization',watch_context:'owned_watch',watch_reference:'Speedmaster 3861',scope_intent:'Engrave the caseback',notes:'',options:{}};
const section={status:'pending',reason:''};
const readiness={draft,brand:{status:'available',data:{id:BRAND,name:'Sample Atelier',kind:'brand',sample_content:true,revision:1}},options:null,intake:null,sections:{quote:section,consent:section,work:section,quality:section,collection:section}};
const refused={id:'consent-1',buyer_id:BUYER,request_id:REQUEST,brand_id:BRAND,request_revision:3,revision:1,purpose:'brand-request-identity',policy_version:'demo-identity-v1',status:'refused',created_at:'2026-11-28T09:00:00Z',updated_at:'2026-11-28T09:00:00Z'};

/** An agreement given earlier for another of the buyer's requests. */
const earlier={...refused,id:'consent-2',request_id:'1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d',status:'active'};

/** Signs the buyer in and answers the request, its readiness and the consent records; anything else is an outage. Returns the consent answers sent.
 * With `rereadFails`, the records stop answering once an answer has been saved. */
async function serve(page:Page,saved:unknown[]=[],rereadFails=false) {
  const sent:unknown[]=[];let records=saved;
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    const withdrawal=`POST ${api}/eligibility/v1/consents/${earlier.id}/withdraw`;
    if(key===`POST ${api}/eligibility/v1/consents`){sent.push(request.postDataJSON());records=[refused];}
    if(key===withdrawal){sent.push(request.postDataJSON());records=[{...earlier,status:'withdrawn',revision:2}];}
    const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{status:200,body:session}
      :key===`GET ${api}/eligibility/v1/consents`&&!(rereadFails&&sent.length)?{status:200,body:{consents:records}}
      :key===`POST ${api}/eligibility/v1/consents`?{status:200,body:{consent:refused,effective_grant:false}}
      :key===withdrawal?{status:200,body:{consent:{...earlier,status:'withdrawn',revision:2},effective_grant:false}}
      :key===`GET ${api}/catalog/v1/request-drafts/${REQUEST}/readiness`?{status:200,body:readiness}
      :key===`GET ${api}/catalog/v1/request-drafts/${REQUEST}`?{status:200,body:draft}
      :key===`GET ${api}/catalog/v1/request-drafts`?{status:200,body:{items:[draft],total:1,next_cursor:null}}
      :{status:503,body:{error:{code:'unavailable',request_id:'consent-test'}}};
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
  return sent;
}

for(const {locale,theme} of PREFERENCES){
  const t=locale==='ar'?ar:en;
  test(`the request asks in one sentence with only Agree and Not now in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const sent=await serve(page);
    await page.goto(`/${locale}/consent?request=${REQUEST}`);
    const sentence=page.locator('main p').filter({hasText:t.before.trim()});
    await expect(sentence).toHaveText(t.sentence);
    await expect(sentence.locator('bdi')).toHaveText('Sample Atelier');
    const form=page.locator('main form');
    // The proof file picker also counts as a button by role; the answers are the buttons themselves.
    await expect(form.locator('button')).toHaveText([t.agree,t.notNow]);
    await expect(page.locator('main input:not([type="file"])'),'no reference field to type').toHaveCount(0);
    await page.getByRole('button',{name:t.notNow,exact:true}).click();
    const status=page.locator('#consent-status');
    await expect(status).toBeFocused();
    await expect(status).toContainText(t.refusedBody);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({request_id:REQUEST,brand_id:BRAND,request_revision:3,decision:'refuse',evidence:null});
    await expect(page.getByRole('link',{name:t.openRequest})).toHaveAttribute('href',`/${locale}/consent?request=${REQUEST}`);
  });

  test(`focus reaches the answer even when the saved record is drawn late in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await serve(page);
    await page.goto(`/${locale}/consent?request=${REQUEST}`);
    const notNow=page.getByRole('button',{name:t.notNow,exact:true});
    await expect(notNow).toBeVisible();
    // From here React and the query cache draw late, so the saved record appears well after the next animation frame.
    await page.evaluate(()=>{
      const later=window.setTimeout.bind(window) as unknown as (handler:TimerHandler,delay?:number,...rest:unknown[])=>number;
      Object.assign(window,{setTimeout:(handler:TimerHandler,delay?:number,...rest:unknown[])=>later(handler,delay||150,...rest)});
      const post=MessagePort.prototype.postMessage as unknown as (this:MessagePort,...args:unknown[])=>void;
      Object.assign(MessagePort.prototype,{postMessage(this:MessagePort,...args:unknown[]){later(()=>post.apply(this,args),150);}});
    });
    await notNow.click();
    await expect(page.locator('#consent-status')).toBeFocused();
  });

  test(`a presented business asking for consent says it is not affiliated in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await serve(page);
    const presented={...readiness,brand:{status:'available',data:{...readiness.brand.data,name:'Atamian'}}};
    await page.route(`**${api}/catalog/v1/request-drafts/${REQUEST}/readiness`,route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(presented)}));
    await page.goto(`/${locale}/consent?request=${REQUEST}`);
    await expect(page.locator('main p bdi')).toHaveText('Atamian');
    await expect(page.locator('main .bt-demo-business')).toHaveText(t.demoNote);
  });

  test(`without a request the page points back to the custom requests in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await serve(page);
    await page.goto(`/${locale}/consent`);
    await expect(page.getByRole('heading',{name:t.noRequestTitle})).toBeVisible();
    await expect(page.getByRole('link',{name:t.openRequests})).toHaveAttribute('href',`/${locale}/custom-requests`);
    await expect(page.locator('main form')).toHaveCount(0);
  });

  test(`an earlier agreement can be withdrawn from its own record in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const sent=await serve(page,[earlier]);
    await page.goto(`/${locale}/consent`);
    await page.getByRole('button',{name:t.withdraw,exact:true}).click();
    const status=page.locator(`#consent-${earlier.id}`);
    await expect(status).toBeFocused();
    await expect(status).toContainText(t.withdrawn);
    expect(sent).toEqual([{expected_revision:1}]);
    await expect(page.getByRole('button',{name:t.withdraw,exact:true})).toHaveCount(0);
  });

  test(`a reload that fails after a saved withdrawal never says nothing was saved in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const sent=await serve(page,[earlier],true);
    await page.goto(`/${locale}/consent`);
    await page.getByRole('button',{name:t.withdraw,exact:true}).click();
    await expect(page.getByRole('heading',{name:t.readFailed})).toBeVisible();
    await expect(page.getByText(t.tryShortly,{exact:true})).toBeVisible();
    expect(sent).toEqual([{expected_revision:1}]);
  });

  test(`a saved brand request opens its own consent in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await serve(page);
    await page.goto(`/${locale}/custom-requests?draft=${REQUEST}`);
    const open=page.getByRole('link',{name:t.fromRequest});
    await expect(open).toHaveAttribute('href',`/${locale}/consent?request=${REQUEST}`);
    await open.click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/consent\\?request=${REQUEST}$`));
    await expect(page.getByRole('button',{name:t.agree,exact:true})).toBeVisible();
  });
}
