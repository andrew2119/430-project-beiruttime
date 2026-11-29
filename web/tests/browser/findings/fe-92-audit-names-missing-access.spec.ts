import {expect,test} from '@playwright/test';
import {OPERATOR,serveOperations} from '../fixtures/operations';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-92: an operator without audit access is told so in plain words, with who
 * the records are open to and the one thing to do next. The page shows no
 * failure and no search form that cannot answer.
 */

const COPY={
 en:{intro:'For operators with audit access: references to recorded changes in reviews, orders and service work.',denied:'This account has no audit access',body:'Audit records are open only to operators who have audit access, for the whole platform or for the selected business.',desk:'Open the operations desk'},
 ar:{intro:'للمشغّلين الذين لديهم صلاحية التدقيق: مراجع التغييرات المسجلة في المراجعات والطلبات وأعمال الخدمة.',denied:'لا توجد صلاحية تدقيق لهذا الحساب',body:'سجلات التدقيق متاحة فقط للمشغّلين الذين لديهم صلاحية التدقيق، على مستوى المنصة أو للنشاط التجاري المحدد.',desk:'افتح مكتب العمليات'},
} as const;

for(const {locale,theme} of PREFERENCES){
 test(`an operator without audit access is told so in ${locale} ${theme}`,async({page,context,baseURL})=>{
  const copy=COPY[locale];
  await chooseTheme(context,baseURL!,theme);
  await serveOperations(page,OPERATOR);
  await page.goto(`/${locale}/operations/audit`);
  const main=page.locator('main');
  await expect(main.getByRole('heading',{level:2,name:copy.denied})).toBeVisible();
  await expect(main.getByText(copy.intro,{exact:true}).first()).toBeVisible();
  await expect(main.getByText(copy.body,{exact:true})).toBeVisible();
  await expect(main.getByRole('link',{name:copy.desk})).toHaveAttribute('href',`/${locale}/operations/dashboard`);
  await expect(main.getByRole('alert')).toHaveCount(0);
  await expect(main.locator('form, input')).toHaveCount(0);
 });
}
