import {expect,test} from '@playwright/test';
import {operationsTabRow,OPERATOR,serveOperations} from '../fixtures/operations';

/**
 * A header that carries a tab row does not move when its page arrives. A header
 * that slides in takes the next tab out from under the pointer reaching for it.
 */
for(const href of ['/operations/verification','/operations/moderation']){
 test(`the tab header of ${href} stands still as the page arrives`,async({page})=>{
  await serveOperations(page,OPERATOR);
  await page.goto(`/en${href}`);
  const header=page.locator('header.hx-head',{has:operationsTabRow(page)});
  await expect(header).toBeVisible();
  await expect(header).toHaveCSS('animation-name','none');
 });
}

for(const locale of ['en','ar']){
 test(`the audit instruction under the title is read in full (${locale})`,async({page})=>{
  await page.setViewportSize({width:900,height:900});
  await serveOperations(page,OPERATOR);
  await page.goto(`/${locale}/operations/audit`);
  const description=page.locator('header.hx-head .hx-count:visible').first();
  await expect(description).toBeVisible();
  await expect.poll(()=>description.evaluate(node=>node.scrollWidth-node.clientWidth)).toBeLessThanOrEqual(1);
 });
}
