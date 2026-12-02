import { describe, expect, it } from 'vitest';
import { tourSteps } from './tour';
import { LAB_COPY } from './copy';

/* Every step explains, in plain words, what is happening here and why the business needs it. It is
 * written for the professor's own eyes, so it never gives an instruction to a presenter. */
const FORBIDDEN = /professor|presenter|tell them|point at|now say|الأستاذ|البروفيسور|المقدّم|العارض|قل لهم/i;

describe('what is happening here', () => {
  it('is labelled in both languages and never says "say" or "professor"', () => {
    expect(LAB_COPY.en.happening).toBe('What’s happening here');
    expect(LAB_COPY.ar.happening).toBe('ما الذي يحدث هنا');
    for (const copy of [LAB_COPY.en, LAB_COPY.ar]) expect(Object.values(copy).filter(value => typeof value === 'string' && FORBIDDEN.test(value))).toEqual([]);
  });

  it.each(tourSteps.map(step => [step.id, step] as const))('%s explains itself in English and Arabic', (_id, step) => {
    expect(step.happening, 'present').toBeDefined();
    expect('say' in step, 'no say field').toBe(false);
    for (const language of ['en', 'ar'] as const) {
      const words = step.happening![language];
      expect(words.trim().length, `${language} is not empty`).toBeGreaterThan(10);
      expect(words, 'no em dash').not.toContain('—');
      expect(words, 'no raw code').not.toMatch(/\b[a-z]+[-_][a-z]+[-_][a-z_-]+\b/);
      expect(words, 'no instruction to a presenter').not.toMatch(FORBIDDEN);
    }
    expect(step.happening!.ar, 'the Arabic is Arabic').toMatch(/[؀-ۿ]/);
  });
});
