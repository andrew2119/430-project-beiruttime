import {expect,test} from '@playwright/test';
import {OPERATOR,serveOperations} from '../fixtures/operations';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-93: until inspections have their live service, the page says so in plain
 * words. It shows no failure to retry and no order form that cannot answer, and
 * it offers the one thing the reader can do next.
 */

const COPY={
 en:{title:'Independent watch inspection',notYet:'Inspections are not available yet',body:'No watch has an inspection result yet. The Beirut Time team still checks and approves each private seller before they sell.',verify:'Check private sellers',browse:'Browse watches'},
 ar:{title:'الفحص المستقل للساعة',notYet:'الفحص غير متاح بعد',body:'لا توجد نتيجة فحص لأي ساعة بعد. ما زال فريق بيروت تايم يتحقق من كل بائع خاص ويوافق عليه قبل أن يبيع.',verify:'التحقق من البائعين',browse:'تصفّح الساعات'},
} as const;

for(const {locale,theme} of PREFERENCES){
 for(const who of ['operator','guest'] as const){
  test(`inspections are plainly not available yet to the ${who} in ${locale} ${theme}`,async({page,context,baseURL})=>{
   const copy=COPY[locale];
   await chooseTheme(context,baseURL!,theme);
   await serveOperations(page,who==='operator'?OPERATOR:undefined);
   await page.goto(`/${locale}/operations/inspections`);
   const main=page.locator('main');
   await expect(main.getByRole('heading',{level:1,name:copy.title})).toBeVisible();
   await expect(main.getByRole('heading',{level:2,name:copy.notYet})).toBeVisible();
   await expect(main.getByText(copy.body,{exact:true})).toBeVisible();
   const next=who==='operator'?{name:copy.verify,href:`/${locale}/operations/verification`}:{name:copy.browse,href:`/${locale}/watches`};
   await expect(main.getByRole('link',{name:next.name})).toHaveAttribute('href',next.href);
   await expect(main.getByRole('alert')).toHaveCount(0);
   await expect(main.getByRole('button'),'nothing to retry or submit').toHaveCount(0);
   await expect(main.locator('form, input')).toHaveCount(0);
  });
 }
}
