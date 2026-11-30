import {readFile} from 'node:fs/promises';
import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * A member downloads their data, sees what must stay and asks for deletion.
 * A guest is asked to sign in and comes straight back, and can find the page
 * from the account and settings pages. A list that could not be read is never
 * reported as empty, and nothing on the page promises that anything is erased.
 */

// The promised wording, written out here so a changed catalog cannot move the expectation with it.
const en={title:'Your data',wallTitle:'Sign in to continue',wall:'Create a free account or sign in to download your data or ask for your account to be deleted.',signin:'Sign in',
  link:'Your data: download or delete',downloadPassword:'Password to download',download:'Download my data',downloaded:'Your file was downloaded.',
  stays:'What must stay',order:'Order: awaiting payment',view:'View',nothing:'No open order, offer or bid of yours was found.',
  unread:'These could not be checked, so something may still be open: Orders',again:'Check again',deletion:'Delete your account',deletePassword:'Password to confirm',
  ask:'Ask to delete my account',requested:'Deletion requested',kept:'Nothing has been erased.',withdraw:'Withdraw my request',wrongPassword:'That password is not correct. Try again.',
  cut:'Older records may be missing from the file for: Security history, Offers'};
const ar:typeof en={title:'بياناتك',wallTitle:'سجّل الدخول للمتابعة',wall:'أنشئ حساباً مجانياً أو سجّل الدخول لتنزيل بياناتك أو طلب حذف حسابك.',signin:'تسجيل الدخول',
  link:'بياناتك: التنزيل أو الحذف',downloadPassword:'كلمة المرور للتنزيل',download:'تنزيل بياناتي',downloaded:'نُزّل ملفك.',
  stays:'ما يجب أن يبقى',order:'طلبية: بانتظار الدفع',view:'عرض التفاصيل',nothing:'لم نجد طلبية أو عرضاً أو مزايدة مفتوحة باسمك.',
  unread:'تعذّر التحقق من هذه الأقسام، فقد يكون فيها ما لا يزال مفتوحاً: الطلبيات',again:'تحقّق مجدداً',deletion:'حذف حسابك',deletePassword:'كلمة المرور للتأكيد',
  ask:'اطلب حذف حسابي',requested:'طُلب الحذف',kept:'لم يُمحَ أي شيء.',withdraw:'سحب طلبي',wrongPassword:'كلمة المرور غير صحيحة. حاول مجدداً.',
  cut:'لا يضم الملف إلا أحدث السجلات في: سجل الأمان، العروض'};

const api='/api/web/v1';
const MEMBER='6c5b4a3d-2e1f-4b0a-9c8d-7e6f5a4b3c2d',OTHER='0f8e1d3c-2b4a-4c6d-8e9f-a1b2c3d4e5f6';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:MEMBER,email:'member@example.test',display_name:'Test Member'},principal:{actor:{subject_id:MEMBER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const order={id:'order-sample-1',listing_id:'listing-sample-1',buyer_id:MEMBER,seller_id:OTHER,organization_id:null,state:'awaiting_payment',order_kind:'sale'};
type Sent={action?:string;password:string};
const deletionPath=`${api}/identity/v1/data-requests/deletion`;

const closed={id:'offer-sample',buyer_id:MEMBER,seller_id:OTHER,organization_id:null,state:'declined'};

/**
 * Signs the member in and answers their records; anything else is an outage. Returns the commands sent.
 * `cut` answers lists that stop at their newest records; `overtaken` takes a request back elsewhere at once
 * and holds the next reading of it until that promise settles. `delayed` holds the reply to the first
 * command until that promise settles, and fails every reading after it; `silent` fails them from the
 * moment that command arrives.
 */
async function member(page:Page,{ordersFail=false,cut=false,overtaken,delayed,silent=false}:{ordersFail?:boolean;cut?:boolean;overtaken?:Promise<void>;delayed?:Promise<void>;silent?:boolean}={}) {
  const sent:Sent[]=[];let unread=false;let state:{state:string;requested_at:string|null}={state:'none',requested_at:null};
  // Noted inside the page as each one is handed to the browser, before any route sees it.
  await page.addInitScript(url=>{
    const sends:string[]=[],real=window.fetch.bind(window);
    Object.assign(window,{deletionSends:sends});
    window.fetch=(input,init)=>{if(init?.method==='POST'&&String(input)===url)sends.push(String(init.body));return real(input,init);};
  },deletionPath);
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    let answer:{status:number;body:unknown}={status:503,body:{error:{code:'unavailable',request_id:'data-test'}}};
    if(key===`POST ${api}/identity/v1/accounts/refresh`)answer={status:200,body:session};
    if(key===`GET ${api}/orders/v1/orders`&&!ordersFail)answer={status:200,body:{items:[order]}};
    if(key===`GET ${api}/pricing/v1/offers`)answer={status:200,body:{items:cut?Array.from({length:50},(_,index)=>({...closed,id:`offer-sample-${index}`})):[]}};
    if(key===`GET ${api}/auction/v1/my-bids`)answer={status:200,body:{items:[],next_cursor:null}};
    if(key===`GET ${api}/catalog/v1/customization-requests`)answer={status:200,body:{items:[],next_cursor:null}};
    if(key===`GET ${api}/identity/v1/data-requests`&&!unread){
      if(sent.length)await overtaken;
      answer={status:200,body:{schema_version:1,...state}};
    }
    if(request.method()==='POST'&&path.startsWith(`${api}/identity/v1/data-requests/`)){
      const command=request.postDataJSON() as Sent;sent.push(command);
      if(command.password!=='right-password')answer={status:422,body:{error:{code:'invalid_password',request_id:'data-test'}}};
      else if(path.endsWith('/export'))answer={status:200,body:{schema_version:1,created_at:'2026-11-30T07:00:00Z',account:{id:MEMBER,email:'member@example.test'},deletion:{schema_version:1,...state},...(cut?{security_history:{items:[],truncated:true},sessions:{items:[],truncated:false}}:{})}};
      else{state=command.action==='request'?{state:'requested',requested_at:'2026-11-30T07:00:00Z'}:{state:'none',requested_at:null};answer={status:200,body:{schema_version:1,...state}};if(overtaken)state={state:'none',requested_at:null};
        if(delayed&&sent.length===1){unread=silent;await delayed;unread=true;}}
    }
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
  return sent;
}

/** The deletion changes sent so far, read after a request of the page's own has been answered. */
async function sentByPage(page:Page) {
  return page.evaluate(async url=>{await fetch(url);return (window as unknown as {deletionSends:string[]}).deletionSends;},`${api}/checkpoint`);
}

/** Leaves for the open order and comes back without a reload, so the signed-in page cache stays. */
async function leaveAndReturn(page:Page,view:string) {
  await page.getByRole('link',{name:view,exact:true}).click();
  await expect(page).toHaveURL(/\/checkout\//);
  await page.goBack();
  await expect(page).toHaveURL(/\/account\/data$/);
}

for(const {locale,theme} of PREFERENCES){
  const t=locale==='ar'?ar:en;
  test(`a guest finds their data page and is asked to sign in in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);
    await page.route('**/api/**',route=>route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({error:{code:'unauthenticated',request_id:'data-test'}})}));
    for(const from of ['account','settings']){
      await page.goto(`/${locale}/${from}`);
      await expect(page.locator('main').getByRole('link',{name:t.link,exact:true})).toHaveAttribute('href',`/${locale}/account/data`);
    }
    // A click made while the page is still starting can be lost: follow the link until the address changes.
    const data=new RegExp(`/${locale}/account/data$`);
    await expect(async()=>{
      if(!data.test(page.url()))await page.locator('main').getByRole('link',{name:t.link,exact:true}).click({timeout:1000});
      await expect(page).toHaveURL(data,{timeout:3000});
    }).toPass({timeout:15000});
    await expect(page.getByRole('heading',{level:1,name:t.title})).toBeVisible();
    await expect(page.getByRole('heading',{name:t.wallTitle})).toBeVisible();
    await expect(page.getByText(t.wall,{exact:true})).toBeVisible();
    await expect(page.locator('main').getByRole('link',{name:t.signin,exact:true})).toHaveAttribute('href',`/${locale}/account?next=%2Faccount%2Fdata`);
    await expect(page.locator('main input')).toHaveCount(0);
  });

  test(`a member sees what must stay and downloads their data in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const sent=await member(page);
    await page.goto(`/${locale}/account/data`);
    const stays=page.getByRole('region',{name:t.stays});
    await expect(stays.getByRole('listitem').filter({hasText:t.order}).getByRole('link',{name:t.view})).toHaveAttribute('href',`/${locale}/checkout/${order.id}`);
    await expect(stays.getByText(t.nothing,{exact:true})).toHaveCount(0);
    const password=page.getByLabel(t.downloadPassword),button=page.getByRole('button',{name:t.download,exact:true});
    await password.fill('wrong-password');await button.click();
    await expect(page.getByText(t.wrongPassword,{exact:true})).toBeVisible();
    await password.fill('right-password');
    const [download]=await Promise.all([page.waitForEvent('download'),button.click()]);
    expect(download.suggestedFilename()).toBe('beirut-time-my-data.json');
    const file=JSON.parse(await readFile((await download.path())!,'utf8'));
    expect(file.identity.account.id).toBe(MEMBER);
    expect(file.orders).toEqual({read:true,items:[order],more:false});
    expect(file.brand_requests).toEqual({read:true,items:[],more:false});
    await expect(page.getByText(t.downloaded,{exact:true})).toBeVisible();
    await expect(password).toHaveValue('');
    expect(sent).toEqual([{password:'wrong-password'},{password:'right-password'}]);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'the page fits the screen').toBe(true);
  });

  test(`a member asks for deletion and takes it back in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const sent=await member(page);
    await page.goto(`/${locale}/account/data`);
    const deletion=page.getByRole('region',{name:t.deletion}),password=deletion.getByLabel(t.deletePassword);
    await password.fill('right-password');
    await deletion.getByRole('button',{name:t.ask,exact:true}).click();
    await expect(deletion.getByText(t.requested,{exact:true})).toBeVisible();
    await expect(deletion).toContainText(t.kept);
    await expect(password).toHaveValue('');
    await password.fill('right-password');
    await deletion.getByRole('button',{name:t.withdraw,exact:true}).click();
    await expect(deletion.getByRole('button',{name:t.ask,exact:true})).toBeVisible();
    await expect(deletion.getByText(t.requested,{exact:true})).toHaveCount(0);
    expect(sent.map(command=>command.action)).toEqual(['request','withdraw']);
  });

  test(`a list that cannot be read is never reported as empty in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await member(page,{ordersFail:true});
    await page.goto(`/${locale}/account/data`);
    const stays=page.getByRole('region',{name:t.stays});
    await expect(stays.getByText(t.unread,{exact:true})).toBeVisible();
    await expect(stays.getByRole('button',{name:t.again,exact:true})).toBeVisible();
    await expect(stays.getByText(t.nothing,{exact:true})).toHaveCount(0);
  });

  test(`a download names the lists that stop at their newest records in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await member(page,{cut:true});
    await page.goto(`/${locale}/account/data`);
    await page.getByLabel(t.downloadPassword).fill('right-password');
    await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:t.download,exact:true}).click()]);
    await expect(page.getByText(t.cut,{exact:true})).toBeVisible();
  });

  test(`a later reading replaces the answer to the member's own request in ${locale} ${theme}`,async({page,context,baseURL})=>{
    let release=()=>{};
    await chooseTheme(context,baseURL!,theme);await member(page,{overtaken:new Promise<void>(resolve=>{release=resolve;})});
    await page.goto(`/${locale}/account/data`);
    const deletion=page.getByRole('region',{name:t.deletion});
    await deletion.getByLabel(t.deletePassword).fill('right-password');
    await deletion.getByRole('button',{name:t.ask,exact:true}).click();
    // The answer to the request shows while the next reading is still held.
    await expect(deletion.getByText(t.requested,{exact:true})).toBeVisible();
    // Left and reopened, the page still shows the confirmed request while the next reading is held.
    await leaveAndReturn(page,t.view);
    await expect(deletion.getByText(t.requested,{exact:true})).toBeVisible();
    release();
    await expect(deletion.getByRole('button',{name:t.ask,exact:true})).toBeVisible();
    await expect(deletion.getByText(t.requested,{exact:true})).toHaveCount(0);
  });

  test(`a change waits for the unanswered one before it, and the newer answer stands in ${locale} ${theme}`,async({page,context,baseURL})=>{
    let release=()=>{};
    await chooseTheme(context,baseURL!,theme);const sent=await member(page,{delayed:new Promise<void>(resolve=>{release=resolve;})});
    await page.goto(`/${locale}/account/data`);
    const deletion=page.getByRole('region',{name:t.deletion}),password=deletion.getByLabel(t.deletePassword);
    const ask=deletion.getByRole('button',{name:t.ask,exact:true}),withdraw=deletion.getByRole('button',{name:t.withdraw,exact:true});
    // Visited once first, so the round trip below stays well inside the held request's own time limit.
    await leaveAndReturn(page,t.view);
    await password.fill('right-password');await ask.click();
    await expect.poll(()=>sent.length).toBe(1);
    await leaveAndReturn(page,t.view);
    await expect(withdraw).toBeVisible();
    await password.fill('right-password');await withdraw.click();
    await expect(password).toBeDisabled();
    expect(await sentByPage(page),'the second change is not sent yet').toHaveLength(1);
    release();
    // Every reading after the first reply fails, so only the replies speak.
    await expect(ask).toBeVisible();
    await expect(deletion.getByText(t.requested,{exact:true})).toHaveCount(0);
    expect(sent.map(command=>command.action)).toEqual(['request','withdraw']);
  });

  test(`a refused newer change leaves the earlier answer standing in ${locale} ${theme}`,async({page,context,baseURL})=>{
    let release=()=>{};
    await chooseTheme(context,baseURL!,theme);const sent=await member(page,{delayed:new Promise<void>(resolve=>{release=resolve;}),silent:true});
    await page.goto(`/${locale}/account/data`);
    const deletion=page.getByRole('region',{name:t.deletion}),password=deletion.getByLabel(t.deletePassword);
    const ask=deletion.getByRole('button',{name:t.ask,exact:true});
    await leaveAndReturn(page,t.view);
    await password.fill('right-password');await ask.click();
    await expect.poll(()=>sent.length).toBe(1);
    // No reading has answered since, so the page still offers the request and the member mistypes.
    await leaveAndReturn(page,t.view);
    await password.fill('wrong-password');await ask.click();
    await expect(password).toBeDisabled();
    expect(await sentByPage(page),'the second change is not sent yet').toHaveLength(1);
    const [refused]=await Promise.all([page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname===deletionPath&&response.status()===422),
      Promise.resolve().then(release)]);
    expect(refused.request().postDataJSON()).toEqual({action:'request',password:'wrong-password'});
    expect((await refused.json()).error.code).toBe('invalid_password');
    expect(sent.map(command=>command.password)).toEqual(['right-password','wrong-password']);
    await expect(deletion.getByText(t.requested,{exact:true})).toBeVisible();
  });
}
