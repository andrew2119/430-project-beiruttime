import { describe, expect, it } from 'vitest';
import { tourSteps } from './tour';

/* Every step says, in plain words, what is happening and why the business needs it. */
describe('say to the professor', () => {
  it.each(tourSteps.map(step => [step.id, step] as const))('%s has a line in English and Arabic', (_id, step) => {
    expect(step.say, 'present').toBeDefined();
    for (const language of ['en', 'ar'] as const) {
      const words = step.say![language];
      expect(words.trim().length, `${language} is not empty`).toBeGreaterThan(10);
      expect(words, 'no em dash').not.toContain('—');
      expect(words, 'no raw code').not.toMatch(/\b[a-z]+[-_][a-z]+[-_][a-z_-]+\b/);
    }
    expect(step.say!.ar, 'the Arabic is Arabic').toMatch(/[؀-ۿ]/);
  });
});
