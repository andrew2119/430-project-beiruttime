import { describe, expect, it } from 'vitest';
import { tourSteps } from './tour';
import { fillPlans } from './sample-answers';

/* The presenter's lines and sample answers: every step says what to see and what to say in both
 * languages, and every step that needs typing has made-up answers to fill in, never a Submit. */

const ALLOWED_EMAIL = /^(sample\.buyer@example\.com|[a-z0-9.+-]+@example\.(com|test))$/;

describe('what you should see and what to say', () => {
  it.each(tourSteps.map(step => [step.id, step] as const))('%s has both lines in English and Arabic', (_id, step) => {
    for (const field of [step.see, step.say]) {
      expect(field, 'present').toBeDefined();
      for (const language of ['en', 'ar'] as const) {
        const words = field![language];
        expect(words.trim().length, `${language} is not empty`).toBeGreaterThan(10);
        expect(words, 'no em dash').not.toContain('—');
        expect(words, 'no raw code').not.toMatch(/\b[a-z]+[-_][a-z]+[-_][a-z_-]+\b/);
      }
      expect(field!.ar, 'the Arabic is Arabic').toMatch(/[؀-ۿ]/);
    }
  });
});

describe('sample answers', () => {
  const typing = ['seller-applies', 'operator-approves-seller', 'browse-watches', 'auction-bid', 'auction-outbid', 'make-offer', 'dealer-answers',
    'business-job-work', 'inspections', 'report-listing', 'operator-handles-report', 'buyer-sends-brand-request',
    'staff-assesses-brand-request', 'staff-sends-brand-quote', 'brand-approves-request'];

  it.each(typing)('%s has a plan that only fills boxes', id => {
    const plan = fillPlans[id];
    expect(plan, 'a plan').toBeDefined();
    expect(plan.fields.length + (plan.pick ? 1 : 0)).toBeGreaterThan(0);
    for (const field of plan.fields) expect(['text', 'file', 'check', 'option'].filter(kind => kind in field), 'a box to fill, never a button').toHaveLength(1);
  });

  it('uses only made-up values', () => {
    for (const plan of Object.values(fillPlans)) {
      for (const field of plan.fields) {
        if ('file' in field) expect(field.file.body.startsWith('DEMO:'), 'a DEMO file').toBe(true);
        if ('text' in field) for (const email of field.text.match(/[^\s]+@[^\s]+/g) ?? []) expect(email).toMatch(ALLOWED_EMAIL);
      }
    }
  });

  it('names exactly what to pick where a box cannot be filled', () => {
    const people = fillPlans['staff-chooses-brand-people'];
    expect(people.fields).toHaveLength(0);
    expect(people.pick!.en).toContain('Elie Daher');
    expect(people.pick!.ar.length).toBeGreaterThan(10);
  });
});
