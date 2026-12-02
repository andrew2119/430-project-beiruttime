import { describe, expect, it } from 'vitest';
import { labChapters, labPitch } from './chapters';
import { tourSteps } from './tour';

describe('the story chapters', () => {
  it('put every step in exactly one chapter, in tour order', () => {
    const listed = labChapters.flatMap(chapter => chapter.stepIds);
    expect(listed).toEqual(tourSteps.map(step => step.id));
  });
  it('name each chapter and its why line in both languages', () => {
    expect(labChapters).toHaveLength(7);
    for (const chapter of labChapters) {
      for (const words of [chapter.title, chapter.why]) {
        expect(words.en.trim()).not.toBe('');
        expect(words.ar.trim()).not.toBe('');
      }
    }
    expect(labPitch.en.trim()).not.toBe('');
    expect(labPitch.ar.trim()).not.toBe('');
  });
});
