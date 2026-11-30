import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * A member changes the email or phone we use to reach them. The page says the
 * current one stays until the new one is confirmed, says plainly that the demo
 * sends nothing and shows its sample code, and changes the contact only once the
 * right code is entered. A number typed with spaces and dashes is accepted.
 */

// The promised wording, written out here so a changed catalog cannot move the expectation with it.
const en={region:'My contact details',stays:'Your current email and phone stay in use until a new one is confirmed with its code.',empty:'Not added yet',email:'Email address',phone:'Phone number',
  recipient:'New email, or phone number with its country code',password:'Confirm your current password',ask:'Request verification code',demo:'This is a demo, so no email or text message is sent. Your sample code is shown here.',
  show:'Show sample code',codeIs:'Sample code:',code:'Six-digit verification code',verify:'Verify contact',wrongCode:'The code could not be verified. It may be expired or already used.',
  wrongPassword:'Confirm your current password and try again.',confirmed:'Confirmed with a demo sample code',reference:'Action reference'};
const ar:typeof en={region:'بيانات الاتصال الخاصة بي',stays:'يبقى بريدك الإلكتروني وهاتفك الحاليان معتمدين إلى أن يُؤكَّد الجديد برمزه.',empty:'لم يُضف بعد',email:'البريد الإلكتروني',phone:'رقم الهاتف',
  recipient:'بريد إلكتروني جديد، أو رقم هاتف مع رمز البلد',password:'أكّد كلمة المرور الحالية',ask:'طلب رمز التحقق',demo:'هذا عرض تجريبي، فلا تُرسل أي رسالة بريد إلكتروني أو رسالة نصية. يظهر رمزك التجريبي هنا.',
  show:'عرض الرمز التجريبي',codeIs:'الرمز التجريبي:',code:'رمز تحقق من ستة أرقام',verify:'توثيق جهة الاتصال',wrongCode:'تعذّر التحقق من الرمز. قد يكون منتهيًا أو مستخدمًا سابقًا.',
  wrongPassword:'أكّد كلمة المرور الحالية وحاول مجددًا.',confirmed:'تم التأكيد برمز تجريبي',reference:'مرجع الإجراء'};

const api='/api/web/v1';
const MEMBER='5b4a3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:MEMBER,email:'member@example.test',display_name:'Test Member'},principal:{actor:{subject_id:MEMBER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const CODE='123456';
type Sent={channel:'email'|'phone';recipient:string;revision:number;proof:string};

/** Signs the member in and keeps their contacts the way the service does; anything else is an outage. Returns the code requests and password confirmations sent. */
async function member(page:Page) {
  const requests:Sent[]=[],bindings:string[]=[];
  const contacts:Record<string,unknown>={revision:1,email:'old@example.test',phone:null,email_verified:true,phone_verified:false,pending_challenge:null};
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    let answer:{status:number;body:unknown}={status:503,body:{error:{code:'unavailable',request_id:'codes-test'}}};
    if(key===`POST ${api}/identity/v1/accounts/refresh`)answer={status:200,body:session};
    if(key===`GET ${api}/identity/v1/private-seller/applications/me`)answer={status:200,body:{application:null}};
    if(key===`GET ${api}/identity/v1/contacts`)answer={status:200,body:contacts};
    if(key===`POST ${api}/identity/v1/accounts/reauthenticate`){
      const body=request.postDataJSON() as {password:string;binding:string};
      if(body.password!=='right-password')answer={status:401,body:{error:{code:'invalid_credentials'}}};
      else{bindings.push(body.binding);answer={status:200,body:{proof:'p'.repeat(48)}};}
    }
    if(key===`POST ${api}/identity/v1/contacts/challenges`){
      requests.push(request.postDataJSON() as Sent);
      contacts.pending_challenge={id:`challenge-${requests.length}`,state:'pending',expires_at:'2026-11-30T09:10:00Z',delivery_mode:'sample_simulator'};
      answer={status:200,body:contacts.pending_challenge};
    }
    if(request.method()==='GET'&&path.endsWith('/sample-code'))answer={status:200,body:{sample:true,code:CODE}};
    if(request.method()==='POST'&&path.endsWith('/verify')){
      if((request.postDataJSON() as {code:string}).code!==CODE)answer={status:400,body:{error:{code:'verification_failed'}}};
      else{
        const asked=requests[requests.length-1];
        Object.assign(contacts,{revision:requests.length+1,[asked.channel]:asked.recipient,[`${asked.channel}_verified`]:true,[`${asked.channel}_sample`]:true,pending_challenge:null});
        answer={status:200,body:contacts};
      }
    }
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
  return {requests,bindings};
}

for(const {locale,theme} of PREFERENCES){
  const t=locale==='ar'?ar:en;
  test(`a new email replaces the old one only after its sample code in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const {requests,bindings}=await member(page);
    await page.goto(`/${locale}/account#contact-details`);
    const own=page.getByRole('region',{name:t.region});
    await expect(own.getByText(t.stays,{exact:true})).toBeVisible();
    await expect(own.getByText(t.empty,{exact:true})).toBeVisible();
    await own.getByLabel(t.recipient).fill('New@example.test');
    await own.getByLabel(t.password).fill('wrong-password');
    await own.getByRole('button',{name:t.ask,exact:true}).click();
    await expect(own.getByText(t.wrongPassword,{exact:true})).toBeVisible();
    expect(requests).toEqual([]);
    await own.getByLabel(t.password).fill('right-password');
    await own.getByRole('button',{name:t.ask,exact:true}).click();
    await expect(own.getByText(t.demo,{exact:true})).toBeVisible();
    // The recovery reference is for a lost answer only.
    await expect(own.getByText(t.reference)).toHaveCount(0);
    await own.getByRole('button',{name:t.show,exact:true}).click();
    await expect(own.getByRole('status').filter({hasText:t.codeIs})).toContainText(CODE);
    await own.getByLabel(t.code).fill('000000');
    await own.getByRole('button',{name:t.verify,exact:true}).click();
    await expect(own.getByText(t.wrongCode,{exact:true})).toBeVisible();
    await expect(own.getByText('old@example.test',{exact:true})).toBeVisible();
    await expect(own.getByText('new@example.test',{exact:true})).toHaveCount(0);
    await own.getByLabel(t.code).fill(CODE);
    await own.getByRole('button',{name:t.verify,exact:true}).click();
    await expect(own.getByText('new@example.test',{exact:true})).toBeVisible();
    await expect(own.getByText('old@example.test',{exact:true})).toHaveCount(0);
    await expect(own.getByText(t.confirmed,{exact:true})).toBeVisible();
    expect(requests).toEqual([{channel:'email',recipient:'new@example.test',revision:1,proof:'p'.repeat(48)}]);
    expect(bindings).toEqual(['email:new@example.test']);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'the page fits the screen').toBe(true);
  });

  test(`a phone number typed with spaces and dashes is accepted in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);const {requests,bindings}=await member(page);
    await page.goto(`/${locale}/account#contact-details`);
    const own=page.getByRole('region',{name:t.region});
    await own.getByRole('radio',{name:t.phone,exact:true}).click();
    await own.getByLabel(t.recipient).fill('+961 70-123 456');
    await own.getByLabel(t.password).fill('right-password');
    await own.getByRole('button',{name:t.ask,exact:true}).click();
    await expect(own.getByText(t.demo,{exact:true})).toBeVisible();
    expect(requests).toEqual([{channel:'phone',recipient:'+96170123456',revision:1,proof:'p'.repeat(48)}]);
    expect(bindings).toEqual(['phone:+96170123456']);
  });
}
