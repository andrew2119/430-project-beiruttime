import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * A guest who opens a private page meets one wall: the chosen watch (photo,
 * name and price) when the page is about one, a sentence saying the account is
 * free, and two choices, "Create account" opening that tab and "Sign in", both
 * coming back to the page the guest was on.
 */

// The promised wording, written out here so a changed catalog cannot move the expectation with it.
const en={wallTitle:'Sign in to continue',register:'Create account',signin:'Sign in',name:'Your name',price:'1,500.00 USD',photo:'Omega Speedmaster dial',
  wallPrices:'Create a free account or sign in to see your price requests.',wallBuying:'Create a free account or sign in to see what you are buying.',
  wallConsent:'Create a free account or sign in to answer a consent request.',wallSeller:'Create a free account or sign in to apply to sell privately.',
  wallRequests:'Create a free account or sign in to save and follow your custom requests.',wallOffers:'Create a free account or sign in to make an offer.',
  wallWatch:'You come straight back to this watch once you are signed in.',reserve:'Sign in or create a free account',inbox:'Create a free account or sign in to see your private notices.'};
const ar:typeof en={wallTitle:'سجّل الدخول للمتابعة',register:'إنشاء حساب',signin:'تسجيل الدخول',name:'اسمك',price:'١٬٥٠٠٫٠٠ دولار أمريكي',photo:'ميناء أوميغا سبيدماستر',
  wallPrices:'أنشئ حساباً مجانياً أو سجّل الدخول لرؤية طلبات الأسعار.',wallBuying:'أنشئ حساباً مجانياً أو سجّل الدخول لرؤية مشترياتك.',
  wallConsent:'أنشئ حساباً مجانياً أو سجّل الدخول للرد على طلب موافقة.',wallSeller:'أنشئ حساباً مجانياً أو سجّل الدخول للتقدّم للبيع الفردي.',
  wallRequests:'أنشئ حساباً مجانياً أو سجّل الدخول لحفظ طلبات التخصيص ومتابعتها.',wallOffers:'أنشئ حساباً مجانياً أو سجّل الدخول لتقديم عرض.',
  wallWatch:'تعود مباشرة إلى هذه الساعة فور تسجيل الدخول.',reserve:'سجّل الدخول أو أنشئ حساباً مجانياً',inbox:'أنشئ حساباً مجانياً أو سجّل الدخول لرؤية إشعاراتك الخاصة.'};

const api='/api/web/v1';
const WATCH='7a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const detail={id:WATCH,revision:1,title:'Omega Speedmaster Professional',brand:'Omega',model:'Speedmaster',location:'Beirut',price:{amount:'1500.00',currency:'USD'},sale_mode:'offer',sale_state:'available',thumbnail:{url:'/icons/bt-192.png',alt:en.photo,alt_ar:ar.photo},published_at:'2026-11-01T00:00:00Z',ends_at:null,demo:true,description:'',condition:'',included_items:[],modified:false,modified_parts:[],photos:[],seller:{display_name:'Seller',kind:'private',completed_sales:null,joined_at:null},assurance:{kind:'private_inspection',status:'pending'}};

/** Answers as a signed-out guest: the session refresh says no one is signed in, the chosen watch is served, and anything else is an outage. */
async function guest(page:Page) {
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{status:401,body:{error:{code:'unauthenticated',request_id:'wall-test'}}}
      :key===`GET ${api}/catalog/v1/discovery/watches/${WATCH}`?{status:200,body:detail}
      :key===`GET ${api}/catalog/v1/request-drafts`?{status:401,body:{error:{code:'unauthenticated',request_id:'wall-test'}}}
      :{status:503,body:{error:{code:'unavailable',request_id:'wall-test'}}};
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
}
const back=(locale:string,next:string)=>({signIn:`/${locale}/account?next=${encodeURIComponent(next)}`,create:`/${locale}/account?mode=register&next=${encodeURIComponent(next)}`});

for(const {locale,theme} of PREFERENCES){
  const t=locale==='ar'?ar:en;
  for(const [route,body] of [['/prices',t.wallPrices],['/buying',t.wallBuying],['/consent',t.wallConsent],['/seller/verification',t.wallSeller],['/custom-requests',t.wallRequests]] as const){
    test(`${route} shows the one wall with both choices returning there in ${locale} ${theme}`,async({page,context,baseURL})=>{
      await chooseTheme(context,baseURL!,theme);await guest(page);
      await page.goto(`/${locale}${route}`);
      const wall=page.getByRole('region',{name:t.wallTitle});
      await expect(wall).toBeVisible();
      await expect(wall.getByText(body,{exact:true})).toBeVisible();
      const links=back(locale,route);
      await expect(wall.getByRole('link',{name:t.register,exact:true})).toHaveAttribute('href',links.create);
      await expect(wall.getByRole('link',{name:t.signin,exact:true})).toHaveAttribute('href',links.signIn);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
    });
  }

  test(`an offer's wall names the chosen watch and Create account opens that tab in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await guest(page);
    await page.goto(`/${locale}/offers?listing=${WATCH}`);
    const wall=page.getByRole('region',{name:t.wallTitle});
    await expect(wall.getByText(detail.title,{exact:true})).toBeVisible();
    await expect(wall.getByText(t.price,{exact:true})).toBeVisible();
    const photo=wall.getByRole('img',{name:t.photo});
    await expect(photo,'the chosen watch\'s photo is drawn').toHaveAttribute('data-image-state','ready');
    await expect(photo.locator('img')).toHaveAttribute('src','/icons/bt-192.png');
    await expect(wall.getByText(t.wallOffers,{exact:true})).toBeVisible();
    await expect(wall.getByText(t.wallWatch,{exact:true})).toBeVisible();
    const links=back(locale,`/offers?listing=${WATCH}`);
    await expect(wall.getByRole('link',{name:t.signin,exact:true})).toHaveAttribute('href',links.signIn);
    await wall.getByRole('link',{name:t.register,exact:true}).click();
    await expect(page).toHaveURL(new RegExp(`/${locale}/account\\?mode=register&next=`));
    await expect(page.getByLabel(t.name),'the create-account tab is the one open').toBeVisible();
  });

  test(`checkout and the inbox keep the sign-in way back and say the account is free in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);await guest(page);
    await page.goto(`/${locale}/checkout?listing_id=${WATCH}`);
    await expect(page.getByRole('link',{name:t.reserve})).toHaveAttribute('href',back(locale,`/checkout?listing_id=${WATCH}`).signIn);
    await page.goto(`/${locale}/inbox`);
    await expect(page.getByText(t.inbox,{exact:true})).toBeVisible();
  });
}
