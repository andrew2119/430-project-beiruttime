import {expect,test,type Page} from '@playwright/test';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/*
 * Nothing on Personalize or the private request form is cut off: the sentence
 * that introduces Personalize wraps inside the window, and on a phone every
 * field of the request form stays inside its card.
 */

const api='/api/web/v1';
const BUYER='6c5b4a3d-2e1f-4b0a-9c8d-7e6f5a4b3c2d';
const session={access_token:'test-token',token_type:'Bearer',expires_in:900,account:{id:BUYER,email:'buyer@example.test',display_name:'Test Buyer'},principal:{actor:{subject_id:BUYER,session_id:'session-1',organization_id:null},roles:['buyer'],permissions:[],organizations:[],organization_grants:[]},access_fingerprint:'fingerprint-1'};
const intro={en:'Choose the parts of a watch',ar:''};

async function serve(page:Page) {
  await page.route('**/api/**',async route=>{
    const request=route.request(),path=new URL(request.url()).pathname,key=`${request.method()} ${path}`;
    const answer=key===`POST ${api}/identity/v1/accounts/refresh`?{status:200,body:session}
      :key===`GET ${api}/catalog/v1/request-drafts`?{status:200,body:{items:[],next_before:null,total:0}}
      :{status:503,body:{error:{code:'unavailable',request_id:'support-test'}}};
    await route.fulfill({status:answer.status,contentType:'application/json',body:JSON.stringify(answer.body)});
  });
}

for(const {locale,theme} of PREFERENCES){
  test(`the Personalize introduction is whole at 1440 in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);
    await serve(page);
    await page.setViewportSize({width:1440,height:900});
    await page.goto(`/${locale}/customize`);
    const line=page.locator('main .hx-status .pd-lede, main .bo-intro').first();
    await expect(line).toBeVisible();
    if(intro[locale])await expect(line).toContainText(intro[locale]);
    expect(await line.evaluate(node=>{
      const box=node.getBoundingClientRect(),range=document.createRange();
      range.selectNodeContents(node);
      const text=range.getBoundingClientRect();
      return node.scrollWidth<=node.clientWidth+1&&text.left>=box.left-1&&text.right<=box.right+1&&box.right<=document.documentElement.clientWidth;
    }),'the whole sentence is inside the window').toBe(true);
  });

  test(`the request form stays inside its card on a phone in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);
    await serve(page);
    await page.setViewportSize({width:390,height:844});
    await page.goto(`/${locale}/custom-requests`);
    const form=page.locator('form.request-form');
    await expect(form.locator('textarea').first()).toBeVisible();
    expect(await form.evaluate(node=>{
      const limit=node.getBoundingClientRect();
      return [...node.querySelectorAll('input:not([type="hidden"]),textarea,button,.pg-toggle')].filter(item=>{
        const box=item.getBoundingClientRect();
        return box.width>0&&(box.left<limit.left-1||box.right>limit.right+1);
      }).map(item=>item.textContent||item.getAttribute('name')||item.tagName);
    }),'no field or choice reaches past the form').toEqual([]);
  });
}
