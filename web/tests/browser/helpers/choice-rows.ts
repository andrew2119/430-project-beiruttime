import type {Page} from '@playwright/test';

/** The words of every choice button on the page that run over more than one line. */
export const wrappedChoices=(page:Page)=>page.locator('main .bt-segment-label').evaluateAll(labels=>labels.filter(label=>{
 const range=document.createRange();
 range.selectNodeContents(label);
 return new Set(Array.from(range.getClientRects(),line=>Math.round(line.top))).size>1;
}).map(label=>label.textContent));
