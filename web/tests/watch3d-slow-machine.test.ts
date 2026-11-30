import { describe, expect, it } from 'vitest';
import { slowRun, tooSlow, type SlowRun } from '@/features/watch3d/watch-viewer';

/** The idle turn rests after how many of these gaps between frames; 0 when it keeps turning. */
function restsAfter(gaps: number[]) {
  let run: SlowRun = { frames: 0, ms: 0 };
  return gaps.findIndex((gap) => tooSlow(run = slowRun(run, gap))) + 1;
}

describe('the idle turn on a slow machine', () => {
  it('rests after two very slow frames, so the rest of the page is not held for seconds', () => {
    expect(restsAfter([0, 1_800, 1_800, 1_800, 1_800, 1_800])).toBe(3);
    expect(restsAfter([0, 300, 300, 300])).toBe(3);
  });
  it('rests after five frames that are only a little slow', () => {
    expect(restsAfter([0, 60, 60, 60, 60])).toBe(0);
    expect(restsAfter([0, 60, 60, 60, 60, 60])).toBe(6);
  });
  it('keeps turning on a smooth machine and after one long gap, such as coming back to the tab', () => {
    expect(restsAfter([0, 16, 17, 16, 33])).toBe(0);
    expect(restsAfter([16, 30_000, 16, 16, 30_000, 16])).toBe(0);
  });
});
