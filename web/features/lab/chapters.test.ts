import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { labChapters, labPitch, pressLabels } from './chapters';
import { tourSteps } from './tour';

/* The chapters group every step exactly once, in tour order, and the button each step names is a
 * button the real pages show, in both languages. */

const ROOT = join(__dirname, '..', '..');

/** Everything the pages say, except the Lab's own files. */
function pageWords(): string {
  const parts: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) { if (name !== 'node_modules' && path !== join(ROOT, 'features', 'lab')) walk(path); }
      else if (/\.(json|ts|tsx)$/.test(name) && !/\.(test|spec)\./.test(name)) parts.push(readFileSync(path, 'utf8'));
    }
  };
  walk(join(ROOT, 'features'));
  walk(join(ROOT, 'shell'));
  return parts.join('\n');
}

describe('chapters', () => {
  it('are the seven named, with every step in exactly one, in tour order', () => {
    expect(labChapters).toHaveLength(7);
    expect(labChapters.flatMap(chapter => chapter.stepIds)).toEqual(tourSteps.map(step => step.id));
    expect(labChapters.map(chapter => chapter.stepIds.length)).toEqual([3, 2, 9, 2, 4, 6, 7]);
  });

  it('have a title and a why line in both languages, and a one-sentence pitch', () => {
    for (const chapter of labChapters) for (const field of [chapter.title, chapter.why]) for (const language of ['en', 'ar'] as const) {
      expect(field[language].trim().length).toBeGreaterThan(3);
      expect(field[language]).not.toContain('—');
    }
    for (const language of ['en', 'ar'] as const) expect(labPitch[language].trim().length).toBeGreaterThan(20);
  });
});

describe('the button each step names', () => {
  const words = pageWords();
  it.each(Object.entries(pressLabels))('%s names a button the page shows, in English and Arabic', (id, label) => {
    expect(tourSteps.find(step => step.id === id)?.press).toEqual(label);
    for (const language of ['en', 'ar'] as const) expect(words, `${language}: ${label[language]}`).toContain(label[language]);
  });

  it('is only on steps that exist', () => {
    for (const id of Object.keys(pressLabels)) expect(tourSteps.map(step => step.id)).toContain(id);
  });
});
