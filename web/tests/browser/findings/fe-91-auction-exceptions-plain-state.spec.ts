import {expect,test} from '@playwright/test';
import {OPERATOR,serveOperations} from '../fixtures/operations';
import {chooseTheme,PREFERENCES} from '../fixtures/worst-case';

/**
 * FE-91: the auction exceptions page says in plain words what an exception is,
 * that none are listed yet and what cannot be done. It shows no failure, no
 * form and nothing to retry, and it offers the one thing to do next.
 */

const COPY={
 en:{title:'Auction exceptions',intro:'For operators. An auction exception is a seller cancelling their own auction, or ending it early, while nobody has bid on it. No bid is changed from this page.',notYet:'Cancelled and early-ended auctions are not listed here yet',body:'Retracting a ceiling and removing a bid are not available, because both change bids that other people placed. For a problem with a bid or a closed sale, contact operations support.',support:'Operations support'},
 ar:{title:'استثناءات المزاد',intro:'للمشغّلين. استثناء المزاد هو أن يلغي البائع مزاده، أو ينهيه مبكراً، ما دام لم يزايد عليه أحد. لا تتغير أي مزايدة من هذه الصفحة.',notYet:'المزادات الملغاة أو المنتهية مبكراً غير مدرجة هنا بعد',body:'سحب الحد الأقصى وإزالة المزايدة غير متاحين، لأن كليهما يغيّر مزايدات قدّمها أشخاص آخرون. لأي مشكلة في مزايدة أو بيع مغلق، تواصل مع دعم العمليات.',support:'دعم العمليات'},
} as const;

for(const {locale,theme} of PREFERENCES){
 test(`auction exceptions are plainly explained to the operator in ${locale} ${theme}`,async({page,context,baseURL})=>{
  const copy=COPY[locale];
  await chooseTheme(context,baseURL!,theme);
  await serveOperations(page,OPERATOR);
  await page.goto(`/${locale}/operations/auction-exceptions`);
  const main=page.locator('main');
  await expect(main.getByRole('heading',{level:1,name:copy.title})).toBeVisible();
  await expect(main.getByText(copy.intro,{exact:true}).first()).toBeVisible();
  await expect(main.getByRole('heading',{level:2,name:copy.notYet})).toBeVisible();
  await expect(main.getByText(copy.body,{exact:true})).toBeVisible();
  await expect(main.getByRole('link',{name:copy.support})).toHaveAttribute('href',`/${locale}/inbox`);
  await expect(main.getByRole('alert')).toHaveCount(0);
  await expect(main.getByRole('button'),'nothing to retry or submit').toHaveCount(0);
  await expect(main.locator('form, input, textarea')).toHaveCount(0);
 });
}
