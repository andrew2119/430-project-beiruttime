import {expect,test,type Page} from '@playwright/test';
import {OPERATOR,serveOperations} from '../fixtures/operations';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * F46/F47: Catalog's brand Approve and Reject need a grant an operator issues
 * after reviewing the quote the buyer accepted. The operator finds the accepted
 * quote on Brand approvals, issues the grant once, and sees it held; an operator
 * who is the buyer, assessor or approver is refused with a reason.
 */

const path='/api/web/v1/eligibility/v1/brand-grants';
const item={request_id:'request-0001',quote_id:'quote-0001',total_minor:125000,currency:'USD',accepted_at:'2026-11-30T10:00:00Z',grant:null};
const issuedGrant={id:'grant-0001',revision:1,status:'valid',quote_revision:1,expires_at:'2026-12-07T10:00:00Z'};
const held={status:'valid',expires_at:'2026-12-07T10:00:00Z'};
const TEXT={
 en:{title:'Brand approvals',issue:'Issue grant',held:'Grant issued',issued:'Grant issued. The brand can now approve or reject this request.',
  refused:'Another operator must review it.',denied:'Access denied'},
 ar:{title:'موافقات العلامات التجارية',issue:'أصدر الإذن',held:'تم إصدار الإذن',issued:'يمكن للعلامة التجارية الآن الموافقة على الطلب أو رفضه.',
  refused:'يجب أن يراجعه مشغّل آخر.',denied:'الوصول مرفوض'},
} as const;

/** Answers the page's list and its one command; posts are counted so a second grant would show. */
async function serveGrants(page:Page,refuse:null|string=null){
 const posts:string[]=[];
 let issued=false;
 await page.route(`**${path}`,async route=>{
  const request=route.request();
  if(request.method()==='POST'){
   posts.push(request.postData()??'');
   if(refuse)return route.fulfill({status:403,contentType:'application/json',body:JSON.stringify({error:{code:refuse,message:'refused',request_id:'support-test',details:{}}})});
   issued=true;
   return route.fulfill({status:201,contentType:'application/json',body:JSON.stringify(issuedGrant)});
  }
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({items:[{...item,grant:issued?held:null}],next_cursor:null})});
 });
 return posts;
}

for(const viewport of [{width:1440,height:900},{width:390,height:844}]){
 test.describe(`at ${viewport.width}`,()=>{
  test.use({viewport});
  for(const {locale,theme} of PREFERENCES){
   const t=TEXT[locale];
   test(`an operator issues the brand approval grant once in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);
    await serveOperations(page,OPERATOR);
    const posts=await serveGrants(page);
    await page.goto(`/${locale}/operations/brand-grants`);
    await expect(page.getByRole('heading',{level:1,name:t.title})).toBeVisible();
    const row=page.getByRole('group',{name:/request-0001/});
    await expect(row).toContainText('quote-0001');
    await row.getByRole('button',{name:t.issue}).click();
    await expect(row).toContainText(t.issued);
    await expect(row.getByRole('button',{name:t.issue}),'no second grant is offered').toHaveCount(0);
    await expect(row.locator('.bt-badge')).toHaveText(t.held);
    expect(posts.map(body=>JSON.parse(body))).toEqual([{quote_id:'quote-0001'}]);
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
    expect(overflow,'nothing runs off the side').toBeLessThanOrEqual(0);
   });

   test(`an operator on the request is refused with the reason in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);
    await serveOperations(page,OPERATOR);
    await serveGrants(page,'reviewer_not_independent');
    await page.goto(`/${locale}/operations/brand-grants`);
    const row=page.getByRole('group',{name:/request-0001/});
    await row.getByRole('button',{name:t.issue}).click();
    await expect(row.getByRole('alert')).toContainText(t.refused);
    await expect(row.getByRole('button',{name:t.issue}),'the step stays available to another operator').toBeVisible();
   });

   test(`an operator without the review permission is told access is denied, not to find another operator, in ${locale} ${theme}`,async({page,context,baseURL})=>{
    await chooseTheme(context,baseURL!,theme);
    await serveOperations(page,OPERATOR);
    await serveGrants(page,'forbidden');
    await page.goto(`/${locale}/operations/brand-grants`);
    const row=page.getByRole('group',{name:/request-0001/});
    await row.getByRole('button',{name:t.issue}).click();
    await expect(row.getByRole('alert')).toContainText(t.denied);
    await expect(row.getByRole('alert')).not.toContainText(t.refused);
   });
  }
 });
}
