import {expect,test} from '@playwright/test';
import {chooseTheme,localePath,PREFERENCES} from '../fixtures/worst-case';
import {openAtRest} from '../visual/at-rest';
import guidance from '../../../../packages/contracts-comms/help-policies/guidance.v1.json';
import {copy} from '../../../features/help-policies/copy';

/*
 * Help speaks to buyers in plain words. The four buyer sections (buying a
 * watch, fees, auctions and offers, payment deadlines) each end with one worked
 * example on its own line, no section uses system wording, and the precise
 * rules kept beside a section for operators never show on the page. Every
 * section is a card that lists one rule per line, and clearing a search is a
 * raised button.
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

  test('lists every section one rule per line',async({page})=>{
   for(const article of articles){
    const section=page.locator(`article[aria-labelledby="help-${article.id}"]`);
    const rules=article[locale].body.split('\n').filter(line=>!line.startsWith(EXAMPLE[locale]));
    expect(rules.length,`${article.id} is more than one block of text`).toBeGreaterThan(1);
    await expect(section.getByRole('listitem')).toHaveText(rules);
   }
  });

  test('clears a search with a raised button',async({page})=>{
   const search=page.getByRole('searchbox',{name:copy[locale].search});
   await search.fill('Whish Money');
   await expect(page.locator('#main-content article')).toHaveCount(1);
   const clear=page.getByRole('button',{name:copy[locale].clear});
   await expect(clear).toHaveAttribute('data-raised','');
   await clear.click();
   await expect(search).toHaveValue('');
   await expect(page.locator('#main-content article')).toHaveCount(articles.length);
  });
 });
}

for(const locale of ['en','ar'] as const){
 for(const size of [{name:'1440',width:1440,height:900},{name:'390',width:390,height:844}]){
  test(`help pictures in ${locale} at ${size.name}`,async({page,context,baseURL},info)=>{
   await page.setViewportSize({width:size.width,height:size.height});
   await chooseTheme(context,baseURL!,'light');
   await openAtRest(page,localePath(locale,'/help'));
   const shoot=async(state:string,fullPage:boolean)=>{
    const name=`help-${state}-${locale}-${size.name}`,file=info.outputPath(`${name}.png`);
    await page.screenshot({path:file,fullPage,animations:'disabled'});
    await info.attach(name,{path:file,contentType:'image/png'});
   };
   await shoot('page',true);
   await page.getByRole('searchbox',{name:copy[locale].search}).fill('Whish Money');
   await expect(page.getByRole('button',{name:copy[locale].clear})).toBeVisible();
   await shoot('search',false);
   expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'nothing runs off the side').toBe(true);
  });
 }
}
