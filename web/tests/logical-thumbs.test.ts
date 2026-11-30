import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// The shared Segmented thumb was measured from the left edge in both reading directions and pinned
// to a physical left: 0 to match. It now travels from the row's inline-start side, and no rule for it
// holds a physical side. (The older header-tab indicator and segmented thumb are frozen legacy parts
// no page draws; they keep their bytes until they are retired.)

/** The moving piece measured under the current option. */
const MOVING = /\.bt-segment-thumb(?![\w-])/;
const STYLES = 'styles';

const rules = (css: string) => [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector: selector.trim(), body }));

describe('the segmented thumb uses logical sides', () => {
  const sheets = readdirSync(STYLES).filter(name => name.endsWith('.css')).map(name => ({ name, css: readFileSync(join(STYLES, name), 'utf8') }));

  it('places the thumb by no physical left or right', () => {
    const physical = sheets.flatMap(({ name, css }) => rules(css)
      .filter(rule => MOVING.test(rule.selector) && /(^|[;\s])(left|right)\s*:/.test(rule.body))
      .map(rule => `${name}: ${rule.selector} {${rule.body.trim()}}`));
    expect(physical).toEqual([]);
  });

  it('keeps no right-to-left override for the thumb', () => {
    const overrides = sheets.flatMap(({ name, css }) => rules(css)
      .filter(rule => MOVING.test(rule.selector) && /dir=["']?rtl/.test(rule.selector))
      .map(rule => `${name}: ${rule.selector}`));
    expect(overrides).toEqual([]);
  });

  it('anchors the thumb at the inline-start side', () => {
    const anchored = sheets.some(({ css }) => rules(css).some(rule => MOVING.test(rule.selector) && /inset-inline-start\s*:\s*0/.test(rule.body)));
    expect(anchored).toBe(true);
  });
});

describe('the inline-start shift', () => {
  // A row 166px across inside its border: items 70px wide, 4, 76 and 148px from its start (the last past the edge, as in a row that scrolls).
  const row = { clientWidth: 166 };
  // Loaded inside the tests so a missing helper fails these cases, not the stylesheet checks above.
  const shift = async () => (await import('../../packages/ui/src/inline-start')).inlineStartShift;
  it('is the left-edge offset in a left-to-right row', async () => {
    const inlineStartShift = await shift();
    expect(inlineStartShift({ offsetLeft: 4, offsetWidth: 70 }, row, false)).toBe(4);
    expect(inlineStartShift({ offsetLeft: 148, offsetWidth: 70 }, row, false)).toBe(148);
  });
  it('travels leftwards from the right edge in a right-to-left row', async () => {
    const inlineStartShift = await shift();
    expect(inlineStartShift({ offsetLeft: 92, offsetWidth: 70 }, row, true)).toBe(-4);
    expect(inlineStartShift({ offsetLeft: 20, offsetWidth: 70 }, row, true)).toBe(-76);
    expect(inlineStartShift({ offsetLeft: -52, offsetWidth: 70 }, row, true)).toBe(-148);
  });
});
