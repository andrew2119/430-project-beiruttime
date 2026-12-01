import {expect,test,type Locator,type Page} from '@playwright/test';

/**
 * The segmented thumb travels from its row's inline-start side in both reading directions,
 * including a row too narrow for its options that scrolls sideways, with no Arabic override.
 */

const words={en:{row:'Reading section'},ar:{row:'قسم القراءة'}} as const;

/** The page's own text is bundled; every request for records answers as an outage. */
async function open(page:Page,locale:'en'|'ar'){
  await page.route('**/api/**',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'unavailable',request_id:'thumb-test'}})}));
  await page.goto(`/${locale}/help`);
  const row=page.getByRole('radiogroup',{name:words[locale].row});
  await expect(row).toHaveAttribute('data-measured','');
  return row;
}
/** How far the thumb sits from the option it should be under, in pixels. */
const gap=(row:Locator)=>row.evaluate(node=>{
  const thumb=node.querySelector('.bt-segment-thumb')!.getBoundingClientRect(),current=node.querySelector('[aria-checked="true"]')!.getBoundingClientRect();
  return Math.max(Math.abs(thumb.left-current.left),Math.abs(thumb.width-current.width));
});

for(const locale of ['en','ar'] as const){
  test.describe(`${locale} at 390`,()=>{
    test.use({viewport:{width:390,height:844}});
    test('the thumb stays under each option of a row that scrolls sideways',async({page})=>{
      const row=await open(page,locale);
      // Narrower than its options even with pictures over labels, so the row scrolls.
      await row.evaluate(node=>{node.parentElement!.style.maxInlineSize='96px';});
      await expect(row).toHaveAttribute('data-overflow','');
      const options=row.getByRole('radio');
      const count=await options.count();
      expect(count).toBeGreaterThan(1);
      for(let index=0;index<count;index++){
        await options.nth(index).click();
        await expect(options.nth(index)).toHaveAttribute('aria-checked','true');
        await expect.poll(()=>gap(row)).toBeLessThan(1.5);
      }
      // The thumb hangs from the inline-start side: the right side in Arabic, the left in English.
      // A glide between options of different widths scales it from that same side, so it never grows from the far edge.
      const anchored=await row.evaluate(node=>{
        const thumb=node.querySelector<HTMLElement>('.bt-segment-thumb')!,style=getComputedStyle(thumb);
        const origin=Number.parseFloat(style.transformOrigin.split(' ')[0]);
        return {direction:style.direction,start:style.insetInlineStart,origin:Math.round(origin-(style.direction==='rtl'?thumb.offsetWidth:0))};
      });
      expect(anchored).toEqual({direction:locale==='ar'?'rtl':'ltr',start:'0px',origin:0});
    });
  });
}
