import {expect,test,type Page} from '@playwright/test';
import {copy} from '../../../features/transaction-reviews/copy';
import {copy as sellerCopy} from '../../../features/seller-profile/copy';

/*
 * A visitor opens a seller's reviews from the seller page. A signed-in buyer rates a released purchase; when
 * the first answer is lost, sending again repeats the same request and the review is saved once.
 */

const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d',SELLER='8e7f6a5b-4c3d-4e2f-9a1b-0c9d8e7f6a5b';
const PURCHASE='be5f6a7b-8c9d-4e0f-9a1b-2c3d4e5f6a7b',LISTING='1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const SECOND='7a8b9c0d-1e2f-4a3b-8c4d-5e6f7a8b9c0d';
const SHOP='3b2a1c0d-9e8f-4b7a-8c6d-1f2e3d4c5b6a';
const TITLE='Tudor Black Bay Fifty-Eight',NAME='Cedar Watches';
const TEXT='The watch matched its photos and the handover was on time.',REPLY='Thank you for buying from us.';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Rami Haddad'},
  principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const reviews={items:[{review_ref:'review-one',rating:5,text:TEXT,reply:REPLY},{review_ref:'review-two',rating:4,text:'ساعة جميلة وتعامل واضح.',reply:null}],
  total:2,average:4.5,distribution:[0,0,0,1,1],page:1,next_page:null};
const purchase={purchase_id:PURCHASE,watch_id:LISTING,listing_id:LISTING,organization_id:null,seller_id:SELLER,released_at:'2026-11-20T10:00:00Z',source_revision:1,quote_revision:1,policy_revision:1};

type Case={second?:boolean;shop?:string;asked?:string[]};
/** Answers the seller and review pages; anything else is an outage. */
async function serve(page:Page,signedIn:boolean,{second=false,shop,asked=[]}:Case={}){
  const sent:string[]=[];
  let moved=false;
  await page.route('**/api/**',async route=>{
    const request=route.request(),url=new URL(request.url()),key=`${request.method()} ${url.pathname}`;
    const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
    if(key===`POST ${api}/identity/v1/accounts/refresh`)return signedIn?json(session):json({error:{code:'unauthorized',request_id:'reviews-test'}},401);
    if(key===`GET ${api}/trust/v1/transaction-reviews/sellers/${shop??SELLER}`){asked.push(key);return json(reviews);}
    if(key===`GET ${api}/orders/v1/releases/reviewable`){
      const other={...purchase,purchase_id:SECOND};
      return json({items:!second?[{...purchase,organization_id:shop??null}]:moved?[other]:[purchase,other]});
    }
    if(key===`POST ${api}/trust/v1/transaction-reviews/purchases/${SECOND}`){
      moved=true;
      const {operation_id}=request.postDataJSON() as {operation_id:string};
      return json({operation_id,state:'stale'});
    }
    if(key===`GET ${api}/catalog/v1/discovery/watches/${LISTING}`)return json({id:LISTING,title:TITLE});
    if(key===`GET ${api}/trust/v1/transaction-reviews/purchases/${PURCHASE}`||key===`GET ${api}/trust/v1/transaction-reviews/purchases/${SECOND}`)return json({review:null});
    if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:'2026-11-28T10:00:00Z'});
    if(key===`GET ${api}/identity/v1/public-profiles/${SELLER}`)return json({
      schema_version:'public-profile.v1',subject_id:SELLER,operation_id:url.searchParams.get('operation_id'),revision:1,state:'ready',
      identity:{name:NAME,city:null,kind:'dealer',member_since:'2026-01-01T00:00:00Z',verification:'dealer_business_verified',logo:null,banner:null},
      sales:{state:'unavailable',released_count:null},reviews:{state:'unavailable',distribution:null},listings:{state:'unavailable',page:1,page_size:20,total:null,items:[]}});
    if(key===`POST ${api}/trust/v1/transaction-reviews/purchases/${PURCHASE}`){
      sent.push(request.postData()??'');
      const {operation_id}=request.postDataJSON() as {operation_id:string};
      return sent.length===1?json({error:{code:'unavailable',request_id:'reviews-test'}},503):json({operation_id,state:'confirmed',revision:1});
    }
    return json({error:{code:'unavailable',request_id:'reviews-test'}},503);
  });
  return sent;
}

const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);
const raw=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-|\d{4}-\d\d-\d\dT/i;

for(const locale of ['en','ar'] as const){
  const t=copy[locale];
  for(const [size,viewport] of [['1440',{width:1440,height:900}],['390',{width:390,height:844}]] as const){
    const camera=(page:Page,project:string)=>(name:string)=>page.screenshot({path:`test-results/shots/${project}/reviews-${name}-${locale}-${size}.png`,fullPage:true});

    test(`a visitor opens a seller's reviews in ${locale} at ${size}`,async({page},info)=>{
      await page.setViewportSize(viewport);
      await serve(page,false);
      const shot=camera(page,info.project.name);
      await page.goto(`/${locale}/sellers/${SELLER}`);
      const entry=page.getByRole('link',{name:sellerCopy[locale].openReviews});
      await expect(entry).toHaveAttribute('href',`/${locale}/reviews?seller=${SELLER}`);
      await shot('seller');
      await entry.click();
      await expect(page.getByRole('heading',{level:1,name:t.sellerTitle})).toBeVisible();
      await expect(page.getByText(TEXT)).toBeVisible();
      await expect(page.getByText(REPLY)).toBeVisible();
      await expect(page.getByRole('link',{name:t.signInAction,exact:true}).last()).toBeVisible();
      await expect(page.getByRole('button',{name:t.send})).toHaveCount(0);
      await expect(page.locator('.bt-page:visible'),'no internal references or raw times').not.toContainText(raw);
      if(locale==='ar')await expect(page.locator('.bt-page:visible'),'one set of figures in Arabic').not.toContainText(/[0-9]/);
      expect(await fits(page),'nothing runs off the side').toBe(true);
      await shot('visitor');
    });

    test(`a buyer rates a released purchase in ${locale} at ${size}`,async({page},info)=>{
      await page.setViewportSize(viewport);
      const sent=await serve(page,true);
      const shot=camera(page,info.project.name);
      await page.goto(`/${locale}/reviews`);
      await expect(page.getByRole('heading',{name:TITLE})).toBeVisible();
      await page.getByRole('textbox',{name:t.text}).fill(TEXT);
      await expect(page.locator('.bt-page:visible'),'no internal references or raw times').not.toContainText(raw);
      if(locale==='ar')await expect(page.locator('.bt-page:visible'),'one set of figures in Arabic').not.toContainText(/[0-9]/);
      expect(await fits(page),'nothing runs off the side').toBe(true);
      await shot('rate');
      if(locale==='ar'){
        await page.getByRole('combobox').click();
        const choices=page.getByRole('listbox');
        await expect(choices.getByRole('option')).toHaveCount(5);
        await expect(choices,'one set of figures in the rating choices').not.toContainText(/[0-9]/);
        await page.keyboard.press('Escape');
        await expect(choices).toHaveCount(0);
      }
      await page.getByRole('button',{name:t.send}).click();
      await expect(page.getByText(t.pending,{exact:true})).toBeVisible();
      if(locale==='ar')await expect(page.locator('.bt-page:visible'),'one set of figures while unanswered').not.toContainText(/[0-9]/);
      await shot('unanswered');
      await page.getByRole('button',{name:t.again}).click();
      await expect(page.getByText(t.saved,{exact:true})).toBeVisible();
      expect(sent).toHaveLength(2);
      expect(sent[1],'the same request is repeated').toBe(sent[0]);
      expect(JSON.parse(sent[0]!)).toMatchObject({kind:'create',subject_id:PURCHASE,actor_id:BUYER,rating:5,text:TEXT});
      if(locale==='ar')await expect(page.locator('.bt-page:visible'),'one set of figures once saved').not.toContainText(/[0-9]/);
      expect(await fits(page),'nothing runs off the side').toBe(true);
      await shot('saved');
    });

    test(`an unanswered review stays while another purchase reloads in ${locale} at ${size}`,async({page})=>{
      await page.setViewportSize(viewport);
      const sent=await serve(page,true,{second:true});
      await page.goto(`/${locale}/reviews`);
      const first=page.locator(`form:has(#review-text-${PURCHASE})`),other=page.locator(`form:has(#review-text-${SECOND})`);
      await first.getByRole('textbox',{name:t.text}).fill(TEXT);
      await first.getByRole('button',{name:t.send}).click();
      await expect(first.getByText(t.pending,{exact:true})).toBeVisible();
      await other.getByRole('textbox',{name:t.text}).fill(TEXT);
      await other.getByRole('button',{name:t.send}).click();
      const listed=page.waitForResponse(response=>response.url().endsWith('/releases/reviewable'));
      await other.getByRole('button',{name:t.reload}).click();
      await listed;
      await expect(other.getByRole('button',{name:t.send})).toBeVisible();
      await first.getByRole('button',{name:t.again}).click();
      await expect(page.getByText(t.saved,{exact:true})).toBeVisible();
      expect(sent).toHaveLength(2);
      expect(sent[1],'the same request is repeated').toBe(sent[0]);
    });

    test(`a shop's purchase is rated from the shop address and its list is read again in ${locale} at ${size}`,async({page})=>{
      await page.setViewportSize(viewport);
      const asked:string[]=[];
      await serve(page,true,{shop:SHOP,asked});
      await page.goto(`/${locale}/reviews?seller=${SHOP}`);
      await page.getByRole('textbox',{name:t.text}).fill(TEXT);
      await page.getByRole('button',{name:t.send}).click();
      await expect(page.getByText(t.pending,{exact:true})).toBeVisible();
      const before=asked.length;
      await page.getByRole('button',{name:t.again}).click();
      await expect(page.getByText(t.saved,{exact:true})).toBeVisible();
      await expect.poll(()=>asked.length,{message:'the public list is read again after the save'}).toBeGreaterThan(before);
      await expect(page.getByRole('link',{name:t.read})).toHaveAttribute('href',`/${locale}/reviews?seller=${SHOP}`);
    });
  }
}
