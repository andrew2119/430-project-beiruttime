import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * A seller schedules an auction from their own watches: they choose a watch by name, enter prices and Beirut
 * dates, see the dates read back with their offset, and then see their auctions as plain cards.
 */

const NOW=new Date('2026-11-28T10:00:00Z');
const api='/api/web/v1';
const SELLER='4d2c1b0a-9e8f-4a7b-8c6d-5e4f3a2b1c0d',BUSINESS='5e3d2c1b-0a9f-4e8b-9d7c-6a5f4e3d2c1b';
const FREE='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',RUNNING='1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const UPCOMING='2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a',FINISHED='3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6a7b';
const LIVE='8b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e',ENDED='9c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f';
const NEXT='ad4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a',CREATED='be5f6a7b-8c9d-4e0f-9a1b-2c3d4e5f6a7b';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:SELLER,email:'seller@example.test',display_name:'Maya Khoury'},
  principal:{actor:{subject_id:SELLER,session_id:'session-1',organization_id:null},roles:['seller'],permissions:['identity.listings.publish'],organizations:[],
    organization_grants:[{organization_id:BUSINESS,roles:['owner'],permissions:['identity.listings.publish']}]},access_fingerprint:'fingerprint-1'};
const listing=(id:string,model:string,reference:string)=>({id,status:'published',revision:1,facts:{brand:'Omega',model,reference,sale_mode:'auction'}});
type Status='scheduled'|'live'|'ended';
const TIMES={live:['2026-11-27T16:00:00Z','2026-12-04T16:00:00Z'],ended:['2026-11-10T16:00:00Z','2026-11-17T16:00:00Z'],scheduled:['2026-12-05T16:00:00Z','2026-12-12T16:00:00Z']} as const;
const lot=(id:string,listing_id:string,status:Status)=>({id,listing_id,currency:'USD',opening_minor:400000,current_minor:status==='scheduled'?0:430000,next_minimum_minor:status==='scheduled'?400000:440000,
  increment_bands:[{from_minor:0,step_minor:10000},{from_minor:500000,step_minor:25000}],starts_at:TIMES[status][0],
  ends_at:TIMES[status][1],status,revision:3,reserve_minor:500000,server_time:NOW.toISOString()});
const STATUS:Record<string,Status>={[LIVE]:'live',[NEXT]:'scheduled',[ENDED]:'ended',[CREATED]:'scheduled'};
const policy=(id:string)=>{const status=STATUS[id]!;return {policy_version:'fixed-end.v2',auction_id:id,revision:3,end_version:1,
  current_ends_at:TIMES[status][1],server_time:NOW.toISOString(),frozen:false,reserve_set:true,reserve_met:false,
  cancellation_eligible:false,mode:status==='ended'?'closed_no_sale':'bidding',schedule_state:status};};

async function serve(page:Page,sent:unknown[]){
  await page.clock.setFixedTime(NOW);
  const lots=[lot(LIVE,RUNNING,'live'),lot(NEXT,UPCOMING,'scheduled'),lot(ENDED,FINISHED,'ended')];
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    const json=(body:unknown,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)});
    if(key===`POST ${api}/identity/v1/accounts/refresh`)return json(session);
    if(key===`GET ${api}/identity/v1/businesses/${BUSINESS}`)return json({id:BUSINESS,public_name:'Cedar Watch Room',kind:'dealer'});
    if(key===`GET ${api}/catalog/v1/seller/listings`)return json({items:[listing(FREE,'Seamaster 300','210.30'),listing(RUNNING,'Speedmaster Professional','310.30'),
      listing(UPCOMING,'Constellation','131.10'),listing(FINISHED,'De Ville','424.10')],next_cursor:null,counts:{}});
    if(key===`GET ${api}/auction/v1/seller/auctions`)return json({items:lots});
    if(key===`GET ${api}/auction/v2/auctions`)return json({items:[]});
    const asked=Object.keys(STATUS).find(id=>key===`GET ${api}/auction/v2/seller/auctions/${id}/policy`);
    if(asked)return json(policy(asked));
    if(key==='POST /api/web/v2/auction-schedules'){
      const body=request.postDataJSON() as {listing_id?:string};
      if(body.listing_id){sent.push(body);lots.unshift(lot(CREATED,body.listing_id,'scheduled'));return json({operation_id:'operation-1',status:'succeeded',code:'created',auction_id:CREATED});}
      return json({starts:{local:'2026-12-05T18:00',utc:'2026-12-05T16:00:00Z',offset:'+02:00',time_zone:'Asia/Beirut'},
        ends:{local:'2026-12-12T18:00',utc:'2026-12-12T16:00:00Z',offset:'+02:00',time_zone:'Asia/Beirut'}});
    }
    return json({error:{code:'unavailable',request_id:'seller-auctions-test'}},503);
  });
}

const words={
  en:{title:'Your auctions',check:'Check the dates',schedule:'Schedule auction',success:'Your auction is scheduled.',view:'View the watch page',noSale:'No sale',scheduled:'Scheduled',
    why:'Choose a watch and check the dates first.',days:'Auction days (Beirut)',previousMonth:'Previous month',nextMonth:'Next month',pickFirst:'Pick the first day',starts:'5 Dec 2026, 6:00 PM Beirut',ends:'12 Dec 2026, 6:00 PM Beirut'},
  ar:{title:'مزاداتك',check:'تحقق من المواعيد',schedule:'جدولة المزاد',success:'تمت جدولة مزادك.',view:'عرض صفحة الساعة',noSale:'بلا بيع',scheduled:'مجدول',
    why:'اختر ساعة وتحقق من المواعيد أولاً.',days:'أيام المزاد (بتوقيت بيروت)',previousMonth:'الشهر السابق',nextMonth:'الشهر التالي',pickFirst:'اختر اليوم الأول',starts:'٥ كانون الأول ٢٠٢٦، ٦:٠٠ م بتوقيت بيروت',ends:'١٢ كانون الأول ٢٠٢٦، ٦:٠٠ م بتوقيت بيروت'},
} as const;
const fits=(page:Page)=>page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1);

for(const {locale,theme} of PREFERENCES){
  const t=words[locale];
  for(const [size,viewport] of [['1440',{width:1440,height:900}],['390',{width:390,height:844}]] as const){
    test(`schedules a chosen watch after reading the Beirut dates back, ${locale} ${theme} at ${size}`,async({page,context,baseURL},info)=>{
      await chooseTheme(context,baseURL!,theme);
      await page.setViewportSize(viewport);
      const sent:unknown[]=[];await serve(page,sent);
      await page.goto(`/${locale}/seller/auctions`);
      const studio=page.locator('.auction-studio');
      await expect(studio.getByRole('heading',{level:1,name:t.title})).toBeVisible({timeout:15000});
      const cards=studio.locator('.auction-policy-panel');
      await expect(cards).toHaveCount(3);
      await expect(cards.nth(0).getByRole('link',{name:'Omega Speedmaster Professional · 310.30'})).toHaveAttribute('href',`/${locale}/watches/${RUNNING}`);
      await expect(cards.nth(1).getByText(t.scheduled,{exact:true})).toBeVisible();
      await expect(cards.nth(2).getByText(t.noSale,{exact:true})).toBeVisible();
      // No record number, rule version or machine time is on the page.
      await expect(studio).not.toContainText(/fixed-end|usd-v2|T\d{2}:\d{2}|[0-9a-f]{8}-[0-9a-f]{4}-/);
      const shots=`test-results/shots/${info.project.name}`;
      await page.screenshot({path:`${shots}/seller-auctions-${locale}-${theme}-${size}.png`,fullPage:true});
      const submit=studio.getByRole('button',{name:t.schedule,exact:true});
      await expect(submit).toBeDisabled();
      await expect(studio.getByText(t.why,{exact:true})).toBeVisible();
      await page.locator('#auction-seller').click();
      await expect(page.getByRole('option',{name:/Cedar Watch Room/})).toBeVisible();
      await page.keyboard.press('Escape');
      await page.locator('#auction-watch').click();
      await expect(page.getByRole('option',{name:'Omega Seamaster 300 · 210.30'})).toBeVisible();
      // No watch that has had an auction is offered again: running, scheduled or finished.
      await expect(page.getByRole('option',{name:/Speedmaster|Constellation|De Ville/})).toHaveCount(0);
      await page.getByRole('option',{name:'Omega Seamaster 300 · 210.30'}).click();
      await page.locator('#auction-opening').fill('4000');
      await page.locator('#auction-step').fill('100');
      await page.locator('#auction-reserve').fill('5000');
      // The days are picked on the calendar, which opens on today's Beirut month; each time is typed beside it.
      const calendar=studio.getByRole('group',{name:t.days});
      const day=(date:number)=>calendar.locator(`[data-day="2026-12-${String(date).padStart(2,'0')}"]`);
      // Each day is read as its whole date.
      await expect(day(5)).toHaveAccessibleName(locale==='ar'?/٥/:'Saturday, December 5, 2026');
      await expect(calendar.getByRole('button',{name:t.previousMonth})).toBeDisabled();
      await calendar.getByRole('button',{name:t.nextMonth}).click();
      await expect(calendar.locator('.bt-calendar-day')).toHaveCount(42);
      await expect(calendar.locator('.bt-calendar-readout')).toHaveText(t.pickFirst);
      await day(12).click();
      await expect(day(12)).toHaveAttribute('aria-pressed','true');
      await day(5).click();
      await expect(day(5)).toHaveAttribute('aria-pressed','true');
      await expect(day(12)).toHaveAttribute('aria-pressed','true');
      await expect(day(8)).toHaveAttribute('aria-pressed','false');
      // Both ends count: 5 to 12 December is eight days.
      await expect(calendar.locator('.bt-calendar-readout')).toContainText(locale==='ar'?'٨ أيام':'8 days');
      await expect(studio.getByRole('button',{name:t.check,exact:true})).toBeDisabled();
      await page.locator('#auction-starts').fill('18:00');
      await page.locator('#auction-ends').fill('18:00');
      await studio.getByRole('button',{name:t.check,exact:true}).click();
      const review=studio.locator('.auction-studio-review');
      await expect(review).toContainText('UTC+02:00');
      await expect(review).toContainText(t.starts);
      await expect(review).toContainText(t.ends);
      // Each time offset stays whole on one line.
      expect(await review.locator('.auction-studio-offset').evaluateAll(nodes=>nodes.map(node=>node.getClientRects().length))).toEqual([1,1]);
      await expect(submit).toBeEnabled();
      expect(await fits(page),'nothing runs off the side').toBe(true);
      await page.screenshot({path:`${shots}/seller-auctions-checked-${locale}-${theme}-${size}.png`,fullPage:true});
      await submit.click();
      await expect(studio.getByText(t.success,{exact:true})).toBeVisible();
      await expect(studio.getByRole('link',{name:t.view})).toHaveAttribute('href',`/${locale}/watches/${FREE}`);
      expect(sent).toEqual([expect.objectContaining({listing_id:FREE,opening_minor:400000,reserve_minor:500000,confirmed_starts_at:'2026-12-05T16:00:00Z',confirmed_ends_at:'2026-12-12T16:00:00Z'})]);
      await expect(cards).toHaveCount(4);
      await expect(cards.nth(0).getByRole('link',{name:'Omega Seamaster 300 · 210.30'})).toBeVisible();
      await expect(cards.nth(0).getByText(t.scheduled,{exact:true})).toBeVisible();
      expect(await fits(page),'nothing runs off the side').toBe(true);
      await page.screenshot({path:`${shots}/seller-auctions-scheduled-${locale}-${theme}-${size}.png`,fullPage:true});
    });
  }
}
