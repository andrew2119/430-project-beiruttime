import {expect,test} from '@playwright/test';
import {labChapters} from '../../../features/lab/chapters';
import {tourSteps} from '../../../features/lab/tour';

/*
 * The existing How to try it step list groups the 33 steps under seven chapter headings, each with
 * its short why line. The step you are on shows the ONE button to press on the page and a plain
 * "What’s happening here" line; a step that only looks has no press line.
 * English and Arabic. The key here is a made-up one of the right shape. Nothing is signed in.
 * Runs only where the Lab is drawn: the Demo Lab look workflow serves the build with the Lab on.
 */

test.skip(process.env.BT_DEMO_LAB!=='on','the Lab is drawn only on the demo copy');

const MADE_UP_KEY=`made-up-key-${'0'.repeat(32)}`;
const ids=tourSteps.map(step=>step.id);
const HAPPENING={en:'What’s happening here',ar:'ما الذي يحدث هنا'} as const;
const PRESS={en:(button:string)=>`Press ${button} on the page.`,ar:(button:string)=>`اضغط «${button}» في الصفحة.`} as const;

for(const locale of ['en','ar'] as const){
 test(`the step list shows the seven chapters and each step's press and say lines, in ${locale}`,async({page})=>{
  await page.setViewportSize({width:1440,height:900});
  await page.route('**/api/**',route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:{code:'unavailable',request_id:'lab-chapters'}})}));
  const stand=async(id:string)=>{
   await page.addInitScript(([key,done])=>{
    localStorage.setItem('bt-lab-key',key as string);
    localStorage.setItem('bt-lab-progress',JSON.stringify({done,hidden:false}));
   },[MADE_UP_KEY,ids.slice(0,ids.indexOf(id))] as const);
   await page.goto(`/${locale}/sample-tabs`);
   return page.locator('.lab-panel .lab-step[aria-current="step"]');
  };
  const step=await stand('seller-applies');
  await expect(step.locator('.lab-step-number')).toHaveText('1');
  const chapters=page.locator('.lab-panel .lab-chapter');
  await expect(chapters,'seven chapter headings').toHaveCount(labChapters.length);
  for(const [index,chapter] of labChapters.entries()){
   await expect(chapters.nth(index)).toContainText(chapter.title[locale]);
   await expect(chapters.nth(index)).toContainText(chapter.why[locale]);
  }
  const first=tourSteps[0];
  await expect(step.locator('.lab-press'),'the one button to press').toHaveText(PRESS[locale](first.press![locale]));
  await expect(step.locator('.lab-happening'),'what is happening').toContainText(HAPPENING[locale]);
  await expect(step.locator('.lab-happening')).toContainText(first.happening![locale]);
  await expect(page.locator('.lab-panel'),'no word of a presenter').not.toContainText(/professor|presenter|الأستاذ|المقدّم/i);
 });
}
