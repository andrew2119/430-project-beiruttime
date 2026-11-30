import {expect,test} from '@playwright/test';
import {copy} from '../../../features/transaction-reviews/copy';

/*
 * A member with a delivered order saves a review, follows the page to the seller's reviews and reads it
 * there, in English and Arabic. The service's side of the same journey, from a released order to the public
 * list, is services/orders/modules/journal/tests/test_purchase_review_end_to_end.py; the answers here keep
 * the shapes that test asserts.
 */

const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d',SELLER='8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b';
const PURCHASE='be5f6a7b-8c9d-4e0f-9a1b-2c3d4e5f6a7b',LISTING='1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',WATCH='2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a';
const TITLE='Tudor Black Bay Fifty-Eight';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Rami Haddad'},
  principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const purchase={purchase_id:PURCHASE,watch_id:WATCH,listing_id:LISTING,organization_id:null,seller_id:SELLER,released_at:'2026-11-20T10:00:00Z',source_revision:2,quote_revision:3,policy_revision:4};
const written={en:'The watch matched its photos and the handover was on time.',ar:'الساعة مطابقة للصور وكان التسليم في موعده.'};

for(const locale of ['en','ar'] as const)for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
  const t=copy[locale];
  test(`a saved review shows on the reviews page in ${locale} at ${viewport.width}`,async({page},info)=>{
    await page.setViewportSize(viewport);
    const saved:{review_ref:string;rating:number;text:string;reply:null}[]=[],sent:unknown[]=[];
    await page.route('**/api/**',async route=>{
      const request=route.request(),key=`${request.method()} ${new URL(request.url()).pathname}`;
      const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
      if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session);
      if(key===`GET ${api}/orders/v1/releases/reviewable`)return json({items:[purchase]});
      if(key===`GET ${api}/catalog/v1/discovery/watches/${LISTING}`)return json({id:LISTING,title:TITLE});
      if(key===`GET ${api}/trust/v1/transaction-reviews/purchases/${PURCHASE}`)
        return json({review:saved.length?{rating:saved[0]!.rating,text:saved[0]!.text}:null});
      if(key===`POST ${api}/trust/v1/transaction-reviews/purchases/${PURCHASE}`){
        const command=request.postDataJSON() as {operation_id:string;rating:number;text:string};
        sent.push(command);
        saved.push({review_ref:'saved-review',rating:command.rating,text:command.text,reply:null});
        return json({operation_id:command.operation_id,state:'confirmed',revision:1});
      }
      if(key===`GET ${api}/trust/v1/transaction-reviews/sellers/${SELLER}`){
        const distribution=[1,2,3,4,5].map(rating=>saved.filter(item=>item.rating===rating).length);
        return json({items:saved,total:saved.length,average:saved.length?saved[0]!.rating:null,distribution,page:1,next_page:null});
      }
      return json({error:{code:'unavailable',request_id:'reviews-test'}},503);
    });
    const picture=async(name:string)=>{
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
      const path=info.outputPath(`${name}-${locale}-${viewport.width}.png`);
      await page.screenshot({path,fullPage:true});
      await info.attach(`${name}-${locale}-${viewport.width}`,{path,contentType:'image/png'});
    };

    await page.goto(`/${locale}/reviews`);
    await expect(page.getByRole('heading',{name:TITLE})).toBeVisible();
    await page.getByRole('textbox',{name:t.text}).fill(written[locale]);
    await page.getByRole('button',{name:t.send}).click();
    await expect(page.getByText(t.saved,{exact:true})).toBeVisible();
    // The page repeats exactly the facts Orders stated; the service refuses a command that differs.
    expect(sent).toEqual([{operation_id:expect.stringMatching(/^[0-9a-f-]{36}$/),kind:'create',rating:5,text:written[locale],actor_id:BUYER,
      subject_id:PURCHASE,watch_id:WATCH,organization_id:null,expected_revision:0,source_revision:2,quote_revision:3,policy_revision:4}]);
    await picture('review-saved');
    await page.getByRole('link',{name:t.read}).click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/reviews\\?seller=${SELLER}$`));
    await expect(page.getByRole('heading',{level:1,name:t.sellerTitle})).toBeVisible();
    await expect(page.getByRole('region',{name:t.listLabel}).getByText(written[locale],{exact:true})).toBeVisible();
    await expect(page.getByRole('heading',{name:t.reviewed}),'the saved review stands where the form was').toBeVisible();
    await expect(page.getByRole('button',{name:t.send})).toHaveCount(0);
    expect(saved).toHaveLength(1);
    await picture('review-shown');
  });

  test(`a reviewed purchase is not offered for rating again after a reload in ${locale} at ${viewport.width}`,async({page},info)=>{
    await page.setViewportSize(viewport);
    await page.route('**/api/**',async route=>{
      const key=`${route.request().method()} ${new URL(route.request().url()).pathname}`;
      const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
      if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session);
      // Orders keeps listing a released purchase after it has been reviewed.
      if(key===`GET ${api}/orders/v1/releases/reviewable`)return json({items:[purchase]});
      if(key===`GET ${api}/catalog/v1/discovery/watches/${LISTING}`)return json({id:LISTING,title:TITLE});
      if(key===`GET ${api}/trust/v1/transaction-reviews/purchases/${PURCHASE}`)return json({review:{rating:4,text:written[locale]}});
      return json({error:{code:'unavailable',request_id:'reviews-test'}},503);
    });
    await page.goto(`/${locale}/reviews`);
    for(const visit of ['first visit','after a reload']){
      await expect(page.getByRole('heading',{name:t.reviewed}),visit).toBeVisible();
      await expect(page.getByText(written[locale],{exact:true}),visit).toBeVisible();
      await expect(page.getByRole('textbox',{name:t.text}),visit).toHaveCount(0);
      await expect(page.getByRole('button',{name:t.send}),visit).toHaveCount(0);
      if(visit==='first visit')await page.reload();
    }
    await expect(page.getByRole('link',{name:t.read})).toHaveAttribute('href',`/${locale}/reviews?seller=${SELLER}`);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
    const path=info.outputPath(`review-already-${locale}-${viewport.width}.png`);
    await page.screenshot({path,fullPage:true});
    await info.attach(`review-already-${locale}-${viewport.width}`,{path,contentType:'image/png'});
  });
}
