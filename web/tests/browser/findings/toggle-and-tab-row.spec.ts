import {expect,test,type Locator,type Page} from '@playwright/test';

/**
 * The one toggle and tab row on the Help page: a bar no wider than its options on a wide
 * screen, one thumb under the current option in both reading directions, arrow keys,
 * a 44px tap area at both widths, no sideways page scroll, and a row that returns to
 * one line when its room grows again.
 */

const words={
  en:{row:'Reading section',all:'All guidance',fees:'Fees and returns',next:'ArrowRight'},
  ar:{row:'قسم القراءة',all:'جميع الإرشادات',fees:'الرسوم والإرجاع',next:'ArrowLeft'},
} as const;

/** The page's own text is bundled; every request for records answers as an outage. */
async function open(page:Page,locale:'en'|'ar'){
  await page.route('**/api/**',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'unavailable',request_id:'row-test'}})}));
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

/** True when the option's picture sits wholly above its label. */
const stacked=(option:Locator)=>option.evaluate(node=>node.querySelector('.bt-segment-icon')!.getBoundingClientRect().bottom<=node.querySelector('.bt-segment-label')!.getBoundingClientRect().top+0.5);

for(const locale of ['en','ar'] as const) for(const screen of [{width:1440,height:900},{width:390,height:844}]){
  test.describe(`${locale} at ${screen.width}`,()=>{
    test.use({viewport:screen});
    test('one thumb follows the current option by pointer and by keyboard',async({page})=>{
      const text=words[locale],row=await open(page,locale);
      const all=row.getByRole('radio',{name:text.all}),fees=row.getByRole('radio',{name:text.fees});
      await expect(all).toHaveAttribute('aria-checked','true');
      await expect(row.locator('.bt-segment-icon svg')).toHaveCount(2);
      await expect.poll(()=>gap(row)).toBeLessThan(1.5);
      await fees.click();
      await expect(fees).toHaveAttribute('aria-checked','true');
      await expect.poll(()=>gap(row)).toBeLessThan(1.5);
      await fees.press(text.next);
      await expect(all).toBeFocused();
      await expect(all).toHaveAttribute('aria-checked','true');
      await expect.poll(()=>gap(row)).toBeLessThan(1.5);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(screen.width);
      const bar=(await row.boundingBox())!,slot=(await page.locator('.hx-navrow').boundingBox())!;
      expect(bar.x).toBeGreaterThanOrEqual(slot.x-0.5);
      expect(bar.x+bar.width).toBeLessThanOrEqual(slot.x+slot.width+0.5);
      if(screen.width>1000){
        expect(bar.width).toBeLessThan(slot.width*0.6);
        // Room a little short of one line stacks the row; the room coming back puts it on one line again.
        await expect(row).toHaveAttribute('data-fit','line');
        expect(await stacked(all)).toBe(false);
        await row.evaluate((node,width)=>{node.parentElement!.style.maxInlineSize=`${width}px`;},Math.floor(bar.width)-10);
        await expect(row).toHaveAttribute('data-fit','stack');
        expect(await stacked(all)).toBe(true);
        await row.evaluate(node=>{node.parentElement!.style.maxInlineSize='';});
        await expect(row).toHaveAttribute('data-fit','line');
        expect(await stacked(all)).toBe(false);
        await expect.poll(()=>gap(row)).toBeLessThan(1.5);
      }
      for(const option of [all,fees]){
        await option.scrollIntoViewIfNeeded();
        const reached=await option.evaluate(node=>{
          const box=node.getBoundingClientRect(),x=box.left+box.width/2,y=box.top+box.height/2;
          return [-21.5,21.5].every(off=>node.contains(document.elementFromPoint(x,y+off)));
        });
        expect(reached).toBe(true);
      }
    });
  });
}
