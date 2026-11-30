import {expect,test} from '@playwright/test';
import {chooseTheme,localePath,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import guidance from '../../../../packages/contracts-comms/help-policies/guidance.v1.json';

/*
 * Help speaks to buyers in plain words. The four buyer sections (buying a
 * watch, fees, auctions and offers, payment deadlines) each end with one worked
 * example on its own line, no section uses system wording, and the precise
 * rules kept beside a section for operators never show on the page.
 */

const BUYER_SECTIONS=['buyer','fees','auction','payments'];
const EXAMPLE={en:'Example:',ar:'مثال:'} as const;
const SYSTEM_WORDS=[/integer cents/i,/\baction reference/i,/\batomic\b/i,/\bcanonical\b/i,/admission order/i,/\bE\d{2}\b/];

type Article={id:string;en:{title:string;body:string};ar:{title:string;body:string};operator?:{en:string;ar:string}};
const articles=(guidance as {articles:Article[]}).articles;

for(const {locale,theme} of PREFERENCES){
 test.describe(`help in ${locale} ${theme}`,()=>{
  test.beforeEach(async({page,context,baseURL})=>{
   await chooseTheme(context,baseURL!,theme);
   await openAtRest(page,localePath(locale,'/help'));
  });

  test('gives each buyer section one worked example on its own line',async({page})=>{
   for(const id of BUYER_SECTIONS){
    const article=articles.find(entry=>entry.id===id)!;
    const section=page.locator(`article[aria-labelledby="help-${id}"]`);
    await expect(section.getByRole('heading',{level:2,name:article[locale].title})).toBeVisible();
    const body=section.locator('.l20-help-copy');
    const text=await body.innerText();
    expect(text.split(EXAMPLE[locale]).length-1,`${id} has one example`).toBe(1);
    expect(text,`${id} starts its example on a new line`).toMatch(new RegExp(`\\n${EXAMPLE[locale]}`));
   }
  });

  test('uses no system wording',async({page})=>{
   const text=await page.locator('#main-content').innerText();
   for(const word of SYSTEM_WORDS)expect(text).not.toMatch(word);
  });

  test('never shows the rules kept for operators',async({page})=>{
   const text=await page.locator('#main-content').innerText();
   const kept=articles.filter(article=>article.operator);
   expect(kept.length).toBeGreaterThan(0);
   for(const article of kept)expect(text).not.toContain(article.operator![locale].slice(0,60));
  });
 });
}
