import { describe, expect, it } from 'vitest';
import { tourSteps } from './tour';

/** What the walker's first full pass found a line leaving out or naming wrongly (w072-p1x), as the page words it. */
const lineOf = (id: string, locale: 'en' | 'ar') => tourSteps.find(step => step.id === id)!.line[locale];

const mustSay: Record<string, { en: string[]; ar: string[] }> = {
  'seller-applies': { en: ['DEMO-'], ar: ['DEMO-'] },
  'operator-approves-seller': { en: ['Assign independent reviewer', 'Reviewer', 'Open review'], ar: ['تعيين مراجع مستقل', 'فتح المراجعة'] },
  'dealer-answers': { en: ['Acting as', 'tick'], ar: ['التصرف باسم'] },
  'live-deal-popup': { en: ['scroll', 'Buy now'], ar: ['اشترِ الآن'] },
  'care-request': { en: ['Explore services', 'Save this service choice', 'books no work yet', 'Accept exact lines and terms'], ar: ['استكشف الخدمات', 'احفظ اختيار الخدمة', 'أرسل السعر'] },
  'business-job-work': { en: ['Customer requests', 'Write the diagnosis', 'Send a price', 'Open job'], ar: ['طلبات العملاء', 'اكتب التشخيص', 'أرسل السعر', 'المهام'] },
  inspections: { en: ['Save handover to buyer', 'Record a new result'], ar: ['حفظ التسليم إلى المشتري', 'تسجيل نتيجة جديدة'] },
  'report-listing': { en: ['Reason', 'once'], ar: ['السبب'] },
};

describe('the Lab lines the walker could not follow', () => {
  for (const [id, words] of Object.entries(mustSay)) {
    for (const locale of ['en', 'ar'] as const) {
      it(`${id} says what the page asks for, in ${locale}`, () => {
        for (const word of words[locale]) expect(lineOf(id, locale), word).toContain(word);
      });
    }
  }
  it('step 21 covers both a watch that already passed and one that has not', () => {
    expect(lineOf('inspections', 'en')).toMatch(/already shows Passed/);
    expect(lineOf('inspections', 'en')).toMatch(/Otherwise/);
  });
  it('the payout reference rule is the one the service enforces (DEMO- then 4 to 64 letters, digits or hyphens)', () => {
    expect(lineOf('seller-applies', 'en')).toMatch(/at least four letters, digits or hyphens/);
  });
});
