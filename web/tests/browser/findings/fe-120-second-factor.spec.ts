import {expect,test,type Page,type Request} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * Account security works instead of saying it is unavailable. A guest is asked
 * to sign in and comes straight back. A member confirms their password, adds the
 * setup key to an authenticator app, confirms one code and saves ten recovery
 * codes once. A setup that was not finished can be started again.
 */

// The promised wording, written out here so a changed catalog cannot move the expectation with it.
const en={title:'Account security',wallTitle:'Sign in to continue',wall:'Create a free account or sign in to set up an authenticator app for your account.',signin:'Sign in',
  empty:'Second factor is not set up',password:'Current password',enroll:'Set up second factor',wrongPassword:'That password is not correct. Try again.',
  secret:'Setup key',confirmCode:'Six-digit confirmation code',confirm:'Confirm setup',enabled:'Second factor is on',done:'I saved my codes',
  enabledBody:'Your authenticator app is set up. Private sellers enter a code from it to change their payout recipient.',refresh:'Refresh settings',
  early:'The earlier setup is still open. Wait until ten minutes have passed since you began it, then try again.',
  expired:'That setup key expired. Enter your password to get a new one.',
  stale:'Your security settings changed. Refresh, then try again.',
  resume:'Setup was started and not finished. The setup key is shown only once, so you can start again ten minutes after you began.'};
const ar:typeof en={title:'أمان الحساب',wallTitle:'سجّل الدخول للمتابعة',wall:'أنشئ حساباً مجانياً أو سجّل الدخول لإعداد تطبيق تحقق لحسابك.',signin:'تسجيل الدخول',
  empty:'عامل التحقق الثاني غير مُعدّ',password:'كلمة المرور الحالية',enroll:'إعداد عامل تحقق ثانٍ',wrongPassword:'كلمة المرور غير صحيحة. حاول مجدداً.',
  secret:'مفتاح الإعداد',confirmCode:'رمز التأكيد المكوّن من ستة أرقام',confirm:'تأكيد الإعداد',enabled:'عامل التحقق الثاني مفعّل',done:'حفظت الرموز',
  enabledBody:'تطبيق التحقق مُعدّ. يُدخل البائعون الأفراد رمزاً منه لتغيير مستلم عائداتهم.',refresh:'تحديث الإعدادات',
  early:'ما زال الإعداد السابق مفتوحاً. انتظر حتى تمرّ عشر دقائق على بدئه ثم حاول مجدداً.',
  expired:'انتهت صلاحية مفتاح الإعداد. أدخل كلمة المرور للحصول على مفتاح جديد.',
  stale:'تغيّرت إعدادات الأمان. حدّثها ثم حاول مجدداً.',
  resume:'بدأ الإعداد ولم يكتمل. يظهر مفتاح الإعداد مرة واحدة فقط، ويمكنك البدء من جديد بعد عشر دقائق من بدايتك.'};

const api='/api/web/v1';
const MEMBER='6c5b4a3d-2e1f-4b0a-9c8d-7e6f5a4b3c2d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:MEMBER,email:'member@example.test',display_name:'Test Member'},principal:{actor:{subject_id:MEMBER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const SECRET='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const NEXT_SECRET='765432ZYXWVUTSRQPONMLKJIHGFEDCBA';
const CODES=Array.from({length:10},(_,index)=>String(index).padStart(32,'a'));
type Sent={operation_id:string;expected_revision:number;kind:'enroll'|'confirm';current_password?:string;proof?:string};

/**
 * Signs the member in and answers the second factor; anything else is an outage. Returns the commands sent.
 * `lapsed` makes the service hold the member to its own revision: the first setup `expired`; it expired and
 * every reading after the first setup began is `unread`; it was `replaced` from somewhere else before this page
 * next reads it; it is still `open` when the member comes back, until `lapse` runs it out; or its first answer
 * is `late`, held until `release`, with the setup open in the same way and every reading after it `unread`.
 */
async function member(page:Page,lapsed?:'expired'|'unread'|'replaced'|'open'|'late') {
  const sent:Sent[]=[],clock={over:false};
  let held={revision:0,state:'empty'},keys=0,release=()=>{};
  const released=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    let answer:{status:number;body:unknown}={status:503,body:{error:{code:'unavailable',request_id:'security-test'}}};
    if(key===`POST ${api}/identity/v1/accounts/refresh`)answer={status:200,body:session};
    if(key===`GET ${api}/identity/v1/two-factor`&&!((lapsed==='unread'||lapsed==='late')&&sent.length)){
      if(lapsed==='replaced'&&sent.length)held={revision:2,state:'enrolling'};
      answer={status:200,body:{schema_version:1,...held}};
    }
    if(key===`POST ${api}/identity/v1/two-factor`){
      const command=request.postDataJSON() as Sent;sent.push(command);
      const base={schema_version:1,operation_id:command.operation_id,revision:command.expected_revision+1};
      if(command.kind==='enroll'&&command.current_password!=='right-password')answer={status:422,body:{error:{code:'invalid_proof'}}};
      else if(lapsed&&command.expected_revision!==held.revision)answer={status:409,body:{error:{code:'stale_revision'}}};
      else if((lapsed==='open'||lapsed==='late')&&command.kind==='enroll'&&held.state==='enrolling'&&!clock.over)answer={status:409,body:{error:{code:'conflict'}}};
      // A setup that ran out still reads as unfinished at the same revision.
      else if((lapsed==='expired'||lapsed==='unread')&&command.kind==='confirm')answer={status:422,body:{error:{code:'expired'}}};
      else{
        held={revision:base.revision,state:command.kind==='enroll'?'enrolling':'enabled'};
        if(lapsed==='late'&&sent.length===1)await released;
        answer={status:200,body:command.kind==='enroll'?{...base,state:'enrolling',secret:keys++?NEXT_SECRET:SECRET}
          :{...base,state:'enabled',recovery_codes:CODES}};
      }
    }
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
  return {sent,lapse:()=>{clock.over=true;},release:()=>release()};
}

/** Leaves for the buyer's own page without a reload, so the signed-in page cache stays. */
async function leave(page:Page) {
  await page.locator('.bt-shell-brand:visible').first().click();
  await expect(page).toHaveURL(/\/buyer$/);
}

async function comeBack(page:Page) {
  await page.goBack();
  await expect(page).toHaveURL(/\/account\/security$/);
}

/**
 * The browser coming back online makes the page read the settings again. A reading under way is never
 * doubled, so a second request going out shows that the page has taken in the first answer.
 */
async function reconnect(page:Page) {
  const asked=(request:Request)=>request.method()==='GET'&&new URL(request.url()).pathname===`${api}/identity/v1/two-factor`;
  for(let reading=0;reading<2;reading++)await expect(async()=>{
    // The page reads the browser's own online flag (PR 426), so the connection really drops and returns.
    await page.context().setOffline(true);
    await Promise.all([page.waitForRequest(asked,{timeout:500}),page.context().setOffline(false)]);
  }).toPass();
}

for(const {locale,theme} of PREFERENCES){
  const t=locale==='ar'?ar:en;
  test(`a guest is asked to sign in and comes back to account security in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);
    await page.route('**/api/**',route=>route.fulfill({status:401,contentType:'application/json',body:JSON.stringify({error:{code:'unauthenticated',request_id:'security-test'}})}));
    await page.goto(`/${locale}/account/security`);
    await expect(page.getByRole('heading',{level:1,name:t.title})).toBeVisible();
    await expect(page.getByRole('heading',{name:t.wallTitle})).toBeVisible();
    await expect(page.getByText(t.wall,{exact:true})).toBeVisible();
    await expect(page.locator('main').getByRole('link',{name:t.signin,exact:true})).toHaveAttribute('href',`/${locale}/account?next=%2Faccount%2Fsecurity`);
    await expect(page.locator('main input')).toHaveCount(0);
  });

  test(`a member sets up a second factor and saves the codes in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const {sent}=await member(page);
    await page.goto(`/${locale}/account/security`);
    await expect(page.getByRole('heading',{name:t.empty})).toBeVisible();
    let readings=0;
    page.on('request',request=>{if(request.method()==='GET'&&new URL(request.url()).pathname===`${api}/identity/v1/two-factor`)readings++;});
    const password=page.getByLabel(t.password);
    await password.fill('wrong-password');
    await page.getByRole('button',{name:t.enroll,exact:true}).click();
    await expect(page.getByText(t.wrongPassword,{exact:true})).toBeVisible();
    await password.fill('right-password');
    await page.getByRole('button',{name:t.enroll,exact:true}).click();
    await expect(page.getByLabel(t.secret)).toHaveValue(SECRET);
    // The setup key is shown once, so nothing on the page may clear it.
    await expect(page.getByRole('button',{name:t.refresh,exact:true})).toHaveCount(0);
    await page.getByLabel(t.confirmCode).fill('123456');
    await page.getByRole('button',{name:t.confirm,exact:true}).click();
    await expect(page.getByText(t.enabled,{exact:true})).toBeVisible();
    await expect(page.locator('main li bdi')).toHaveText(CODES);
    await page.getByRole('button',{name:t.done,exact:true}).click();
    await expect(page.locator('main li bdi')).toHaveCount(0);
    await expect(page.getByText(t.enabledBody,{exact:true})).toBeVisible();
    // The service checks a code only for a protected change, so this page asks for none.
    await expect(page.locator('main input')).toHaveCount(0);
    expect(sent.map(command=>command.kind)).toEqual(['enroll','enroll','confirm']);
    expect(sent[2]).toMatchObject({expected_revision:1,proof:'123456'});
    expect(readings,'an accepted setup or confirmation starts no reading of its own').toBe(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'the codes and key fit the screen').toBe(true);
  });

  for(const lapsed of ['expired','unread'] as const)test(`a member whose setup key expired can start again (${lapsed}) in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const {sent}=await member(page,lapsed);
    await page.goto(`/${locale}/account/security`);
    await page.getByLabel(t.password).fill('right-password');
    await page.getByRole('button',{name:t.enroll,exact:true}).click();
    await expect(page.getByLabel(t.secret)).toHaveValue(SECRET);
    await page.getByLabel(t.confirmCode).fill('123456');
    await page.getByRole('button',{name:t.confirm,exact:true}).click();
    await expect(page.getByText(t.expired,{exact:true})).toBeVisible();
    await expect(page.getByLabel(t.secret)).toHaveCount(0);
    await expect(page.getByText(t.resume,{exact:true})).toHaveCount(0);
    // Left and reopened without a reload, the page still offers a new setup while readings fail.
    if(lapsed==='unread'){await leave(page);await comeBack(page);}
    await page.getByLabel(t.password).fill('right-password');
    await page.getByRole('button',{name:t.enroll,exact:true}).click();
    await expect(page.getByLabel(t.secret)).toHaveValue(NEXT_SECRET);
    expect(sent.map(command=>[command.kind,command.expected_revision])).toEqual([['enroll',0],['confirm',1],['enroll',1]]);
  });

  test(`a member who comes back to an unfinished setup can start again after ten minutes in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const {sent,lapse}=await member(page,'open');
    await page.goto(`/${locale}/account/security`);
    await page.getByLabel(t.password).fill('right-password');
    await page.getByRole('button',{name:t.enroll,exact:true}).click();
    await expect(page.getByLabel(t.secret)).toHaveValue(SECRET);
    await leave(page);await comeBack(page);
    await reconnect(page);
    await expect(page.getByText(t.resume,{exact:true})).toBeVisible();
    await expect(page.getByLabel(t.secret)).toHaveCount(0);
    await page.getByLabel(t.password).fill('right-password');
    await page.getByRole('button',{name:t.enroll,exact:true}).click();
    await expect(page.getByText(t.early,{exact:true})).toBeVisible();
    lapse();
    await page.getByRole('button',{name:t.enroll,exact:true}).click();
    await expect(page.getByLabel(t.secret)).toHaveValue(NEXT_SECRET);
    expect(sent.map(command=>[command.kind,command.expected_revision])).toEqual([['enroll',0],['enroll',1],['enroll',1]]);
  });

  test(`a setup answered after the member left still moves the revision on in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const {sent,release,lapse}=await member(page,'late');
    await page.goto(`/${locale}/account/security`);
    await page.getByLabel(t.password).fill('right-password');
    await page.getByRole('button',{name:t.enroll,exact:true}).click();
    await expect.poll(()=>sent.length).toBe(1);
    await leave(page);
    const answered=page.waitForResponse(response=>response.request().method()==='POST'&&new URL(response.url()).pathname===`${api}/identity/v1/two-factor`);
    release();await(await answered).finished();
    await comeBack(page);
    // The key was never shown, and readings fail, so only the kept answer can say where the settings stand.
    await expect(page.getByText(t.resume,{exact:true})).toBeVisible();
    await expect(page.getByLabel(t.secret)).toHaveCount(0);
    await page.getByLabel(t.password).fill('right-password');
    await page.getByRole('button',{name:t.enroll,exact:true}).click();
    // The revision was right, so the only refusal left is that the earlier setup has not run out.
    await expect(page.getByText(t.early,{exact:true})).toBeVisible();
    lapse();
    await page.getByRole('button',{name:t.enroll,exact:true}).click();
    await expect(page.getByLabel(t.secret)).toHaveValue(NEXT_SECRET);
    expect(sent.map(command=>[command.kind,command.expected_revision])).toEqual([['enroll',0],['enroll',1],['enroll',1]]);
  });

  test(`a setup key replaced from somewhere else is put away in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const {sent}=await member(page,'replaced');
    await page.goto(`/${locale}/account/security`);
    await page.getByLabel(t.password).fill('right-password');
    await page.getByRole('button',{name:t.enroll,exact:true}).click();
    await expect(page.getByLabel(t.secret)).toHaveValue(SECRET);
    await reconnect(page);
    await page.getByLabel(t.confirmCode).fill('123456');
    await page.getByRole('button',{name:t.confirm,exact:true}).click();
    await expect(page.getByText(t.stale,{exact:true})).toBeVisible();
    await expect(page.getByText(t.resume,{exact:true})).toBeVisible();
    await expect(page.getByLabel(t.secret)).toHaveCount(0);
    await expect(page.getByRole('button',{name:t.refresh,exact:true})).toBeEnabled();
    // The confirmation named the key it was typed for, not the newer setup.
    expect(sent.at(-1)).toMatchObject({kind:'confirm',expected_revision:1});
  });
}
