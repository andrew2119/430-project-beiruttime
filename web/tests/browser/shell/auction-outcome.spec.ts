import {expect,test,type Page} from '@playwright/test';

/*
 * An auction watch whose sale has closed keeps its result on the page: the winner and the winning bid, or a
 * plain reason why nothing sold. The result sits with the auction panel, above it.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const BUYER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d',ORDER='9c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Rami Haddad'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const WATCH='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',AUCTION='8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e';
const PHOTO=`${api}/catalog/v1/listings/${WATCH}/photos/front/detail`;
const PNG=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==','base64');
const WINNER='Bidder 3f2a9c1d';
const watch={id:WATCH,revision:1,title:'Omega Speedmaster Professional Moonwatch',brand:'Omega',model:'Speedmaster',location:'Beirut',price:{amount:'4000.00',currency:'USD'},sale_mode:'auction',sale_state:'ended',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:'2026-11-27T18:00:00Z',demo:false,description:'',condition:'Very good',included_items:[],modified:false,modified_parts:[],photos:[{id:'front',url:PHOTO,alt:'Front of the watch'}],media_state:'available',seller:{display_name:'Private seller',kind:'private',completed_sales:null,joined_at:null},assurance:{kind:'private_inspection',status:'unavailable'},history:null};

type Outcome='sold'|'winner'|'loser'|'no_bids'|'reserve'|'review'|'pending';

async function serve(page:Page,outcome:Outcome){
  const bid=outcome!=='no_bids',unsold=outcome==='no_bids'||outcome==='reserve';
  const amount=bid?430000:400000;
  const lot={id:AUCTION,listing_id:WATCH,currency:'USD',opening_minor:400000,current_minor:amount,next_minimum_minor:amount+10000,increment_bands:[{from_minor:0,step_minor:10000}],starts_at:'2026-11-24T10:00:00Z',ends_at:'2026-11-27T18:00:00Z',server_time:NOW.toISOString(),revision:3,accepted_sequence:bid?1:0,rules_version:'fixed-end.v2',extension_policy:'never',high_value_minor:1000000,reserve_set:outcome==='reserve',leader:bid?WINNER:null,status:'ended',mode:unsold?'closed_no_sale':'closed_winner'};
  const money={amount:`${amount/100}.00`,currency:'USD'};
  const snapshot={auction_id:AUCTION,listing_id:WATCH,revision:3,last_sequence:bid?1:0,current_price:money,opening_price:{amount:'4000.00',currency:'USD'},server_time:NOW.toISOString(),starts_at:'2026-11-24T10:00:00Z',ends_at:'2026-11-27T18:00:00Z',end_version:1,status:'ended',bids:bid?[{sequence:1,bidder_label:WINNER,amount:money,accepted_at:'2026-11-27T17:40:00Z'}]:[],history_truncated:false};
  const result={auction_id:AUCTION,end_version:1,close_version:1,status:outcome==='review'?'allocation_denied':outcome==='pending'?'allocation_pending':unsold?'no_sale':'closed',reason:outcome==='no_bids'?'no_bids':outcome==='reserve'?'reserve_not_met':null,winner:unsold?null:WINNER,closing_minor:amount,currency:'USD',order_available:!unsold};
  await page.clock.setFixedTime(NOW);
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
    if(path===PHOTO)return route.fulfill({contentType:'image/png',body:PNG});
    if(key===`POST ${api}/identity/v1/accounts/refresh`)return outcome==='winner'||outcome==='loser'||outcome==='review'?json(session):json({error:{code:'unauthorized',request_id:'outcome-test'}},401);
    if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}`)return json(watch);
    if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}/auction`)return json({state:'available',snapshot});
    if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW.toISOString()});
    if(key===`GET ${api}/auction/v2/auctions`||key===`GET ${api}/auction/v1/auctions`)return json({items:[lot]});
    if(key===`GET ${api}/auction/v1/my-bids`)return json({items:[],next_cursor:null});
    if(key===`GET ${api}/auction/v2/auctions/${AUCTION}/my-prebid`)return json({operation:null});
    if(key===`GET ${api}/auction/v1/auctions/${AUCTION}/fixed-end-result`)return json(result);
    if(key===`GET ${api}/auction/v1/auctions/${AUCTION}/my-fixed-end-result`)return json(outcome==='winner'?{won:true,order_id:ORDER}:{won:outcome==='review',order_id:null});
    return json({error:{code:'unavailable',request_id:'outcome-test'}},503);
  });
}

const words={
  en:{title:'Auction result',closed:'Auction closed',winner:'Winner',winning:'Winning bid',highest:'Highest bid',stale:'This result could not be refreshed',retry:'Reload',
    no_bids:'No sale. No bids were placed, so there is no winner and no order.',
    reserve:'No sale. The highest bid did not reach the reserve price, so there is no winner and no order.',
    review:'Bidding ended, and the result is under review before an order can be made.',
    won:'You won this auction.',pay:'Continue to simulated payment'},
  ar:{title:'نتيجة المزاد',closed:'أُغلق المزاد',winner:'الفائز',winning:'المزايدة الفائزة',highest:'أعلى مزايدة',stale:'تعذّر تحديث هذه النتيجة',retry:'أعد التحميل',
    no_bids:'لم يتم البيع. لم تُقدَّم أي مزايدة، فلا فائز ولا طلب.',
    reserve:'لم يتم البيع. أعلى مزايدة لم تبلغ السعر الاحتياطي، فلا فائز ولا طلب.',
    review:'انتهت المزايدة، والنتيجة قيد المراجعة قبل إنشاء الطلب.',
    won:'فزت بهذا المزاد.',pay:'تابع إلى الدفع التجريبي'},
} as const;
// The one money form in each language.
const PRICE={en:'4,300.00 USD',ar:'٤٬٣٠٠٫٠٠ USD'} as const;

for(const locale of ['en','ar'] as const){
  const t=words[locale];
  for(const outcome of ['sold','winner','loser','no_bids','reserve','review'] as const){
    test(`keeps the ${outcome} result on a closed auction watch in ${locale}`,async({page},info)=>{
      await serve(page,outcome);
      const signedIn=outcome==='winner'||outcome==='loser'||outcome==='review';
      const own=signedIn?page.waitForResponse(response=>response.url().endsWith('/my-fixed-end-result'),{timeout:15000}):null;
      await page.setViewportSize({width:1440,height:900});
      await page.goto(`/${locale}/watches/${WATCH}`);
      await own;
      const card=page.locator('.auction-result');
      await expect(card.getByRole('heading',{name:t.title})).toBeVisible({timeout:15000});
      await expect(card).toHaveCount(1);
      if(outcome==='sold'||outcome==='winner'||outcome==='loser'){
        await expect(card.getByText(t.closed,{exact:true})).toBeVisible();
        await expect(card.getByText(t.winner,{exact:true})).toBeVisible();
        await expect(card.getByText(WINNER,{exact:true})).toBeVisible();
        await expect(card.getByText(t.winning,{exact:true})).toBeVisible();
        await expect(card).toContainText(PRICE[locale]);
      }else{
        await expect(card.getByText(t[outcome],{exact:true})).toBeVisible();
        await expect(card.getByText(WINNER)).toHaveCount(0);
        await expect(card.getByText(t.highest,{exact:true})).toHaveCount(outcome==='reserve'?1:0);
        // An unmet reserve shows the highest bid; a sale with no bids or under review shows no price.
        if(outcome==='reserve')await expect(card).toContainText(PRICE[locale]);
        else await expect(card).not.toContainText(PRICE[locale]);
      }
      if(outcome==='winner'){
        await expect(card.getByText(t.won,{exact:true})).toBeVisible();
        await expect(card.getByRole('link',{name:t.pay})).toHaveAttribute('href',`/${locale}/checkout/${ORDER}`);
      }else{
        await expect(card.getByText(t.won,{exact:true})).toHaveCount(0);
        await expect(card.getByRole('link',{name:t.pay})).toHaveCount(0);
      }
      const panel=page.locator('.live-auction');
      await expect(panel.locator('.live-auction-stats')).toBeVisible();
      const above=await card.boundingBox(),below=await panel.boundingBox();
      expect(above!.y+above!.height,'the result comes before the auction panel').toBeLessThanOrEqual(below!.y+1);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
      const shots=`test-results/shots/${info.project.name}`;
      await page.screenshot({path:`${shots}/auction-result-${outcome}-${locale}.png`,fullPage:true});
      await page.locator('#discovery-live-auction').screenshot({path:`${shots}/auction-result-${outcome}-${locale}-close.png`});
      await page.setViewportSize({width:390,height:844});
      await expect(card).toBeVisible();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side on a phone').toBe(true);
      await page.screenshot({path:`${shots}/auction-result-${outcome}-${locale}-390.png`,fullPage:true});
      await page.locator('#discovery-live-auction').screenshot({path:`${shots}/auction-result-${outcome}-${locale}-390-close.png`});
    });
  }
  // Only a result still being settled is asked again (a settled one is final), so the kept result is the winner whose order is being made.
  test(`keeps a shown result when a later refresh fails in ${locale}`,async({page})=>{
    test.setTimeout(60000);
    await serve(page,'pending');
    await page.goto(`/${locale}/watches/${WATCH}`);
    const card=page.locator('.auction-result');
    await expect(card.getByText(WINNER,{exact:true})).toBeVisible({timeout:15000});
    await page.route(`**${api}/auction/v1/auctions/${AUCTION}/fixed-end-result`,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'unavailable',request_id:'outcome-test'}})}));
    await expect(card.getByText(t.stale,{exact:true})).toBeVisible({timeout:30000});
    await expect(card.getByText(WINNER,{exact:true})).toBeVisible();
    await expect(card).toContainText(PRICE[locale]);
    await expect(card.getByRole('button',{name:t.retry})).toBeVisible();
  });
}
