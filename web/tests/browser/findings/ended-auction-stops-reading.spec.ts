import {expect,test,type Page} from '@playwright/test';
import en from '../../../features/discovery/en.json';
import ar from '../../../features/discovery/ar.json';

/*
 * A watch whose auction has ended or been cancelled shows its final state and then stops asking.
 * The live auction is read about once a second only while bidding can still change it; once the
 * snapshot says the auction is over, the open page makes no further auction reads.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const WATCH='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',AUCTION='8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e';
const AUCTION_READ=`${api}/catalog/v1/discovery/watches/${WATCH}/auction`;
const money={amount:'4300.00',currency:'USD'};
const watch={id:WATCH,revision:1,title:'Omega Speedmaster Professional Moonwatch',brand:'Omega',model:'Speedmaster',location:'Beirut',price:{amount:'4000.00',currency:'USD'},sale_mode:'auction',sale_state:'ended',thumbnail:null,published_at:'2026-11-01T00:00:00Z',ends_at:'2026-11-27T18:00:00Z',demo:false,description:'',condition:'Very good',included_items:[],modified:false,modified_parts:[],photos:[],media_state:'available',seller:{display_name:'Private seller',kind:'private',completed_sales:null,joined_at:null},assurance:{kind:'private_inspection',status:'unavailable'},history:null};

async function serve(page:Page,status:'ended'|'cancelled'){
  const snapshot={auction_id:AUCTION,listing_id:WATCH,revision:3,last_sequence:1,current_price:money,opening_price:{amount:'4000.00',currency:'USD'},server_time:NOW.toISOString(),starts_at:'2026-11-24T10:00:00Z',ends_at:'2026-11-27T18:00:00Z',end_version:1,status,bids:[{sequence:1,bidder_label:'Bidder 3f2a9c1d',amount:money,accepted_at:'2026-11-27T17:40:00Z'}],history_truncated:false};
  const reads={count:0};
  await page.clock.setFixedTime(NOW);
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    const json=(body:unknown,code=200)=>route.fulfill({status:code,contentType:'application/json',body:JSON.stringify(body)});
    if(key===`POST ${api}/identity/v1/accounts/refresh`)return json({error:{code:'unauthorized',request_id:'ended-poll'}},401);
    if(key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}`)return json(watch);
    if(key===`GET ${AUCTION_READ}`){reads.count++;return json({state:'available',snapshot});}
    if(key===`GET ${api}/catalog/v1/discovery/watches`)return json({items:[],next_cursor:null,server_time:NOW.toISOString()});
    return json({error:{code:'unavailable',request_id:'ended-poll'}},503);
  });
  return reads;
}

for(const locale of ['en','ar'] as const){
  const t=locale==='ar'?ar:en;
  for(const status of ['ended','cancelled'] as const){
    test(`an ${status} auction is read once and then left alone in ${locale}`,async({page})=>{
      test.setTimeout(60_000);
      const reads=await serve(page,status);
      await page.goto(`/${locale}/watches/${WATCH}`);
      await expect(page.locator('#live-auction-title')).toHaveText(t.auctionTitle,{timeout:15000});
      await expect(page.locator('.live-auction-heading [role="status"]')).toHaveText(t[status]);
      // Long enough for the once-a-second live read to ask thirty more times and the summary line's
      // thirty-second refresh to come round once.
      await page.waitForTimeout(32_000);
      expect(reads.count,'an ended auction makes at most one auction read while it sits open').toBeLessThanOrEqual(1);
    });
  }
}
