import { describe, expect, it } from 'vitest';
import { handoverChange, handoverDrawn, handoverFailed, handoverLoaded, handoverStart, type Handover } from '../../packages/ui/src/foundation/figure-handover';

/**
 * The hand-over from a still figure to the rolling digits, step by step:
 * each step is what the figure does on a draw, a change, the digits arriving
 * or the digits failing, so the cases read as a figure on a page would.
 */

type Digits = 'digits';
const Flow:Digits = 'digits';

/** A still figure: draws once, then is drawn again with each figure in turn. */
function drawStill(first:{value:number; prefix?:string; suffix?:string}, ...later:{value:number; prefix?:string; suffix?:string}[]) {
  let state:Handover<Digits> = handoverStart(first);
  for (const figure of later) state = handoverChange(state, figure, true);
  return state;
}

describe('a still figure hands its first change to the rolling digits', () => {
  it('draws plain text until it changes', () => {
    const state = handoverStart<Digits>({value:1000});
    expect(handoverChange(state, {value:1000}, true)).toBe(state);
    expect(handoverDrawn(state, {value:1000}, true)).toEqual({still:{value:1000}});
  });
  it('holds the figure it showed while the digits load, then rolls from it to the new one', () => {
    let state = drawStill({value:1000}, {value:1250});
    expect(handoverDrawn(state, {value:1250}, true)).toEqual({still:{value:1000}});
    state = handoverLoaded(state, Flow);
    expect(handoverDrawn(state, {value:1250}, true)).toEqual({Flow, from:{value:1000}, to:{value:1250}});
  });
  it('keeps the first figure held through a second change, and rolls to the latest', () => {
    let state = drawStill({value:1000}, {value:1250}, {value:1300});
    expect(handoverDrawn(state, {value:1300}, true)).toEqual({still:{value:1000}});
    state = handoverLoaded(state, Flow);
    expect(handoverDrawn(state, {value:1300}, true)).toEqual({Flow, from:{value:1000}, to:{value:1300}});
  });
  it('lets the loaded digits take every later change themselves', () => {
    const state = handoverLoaded(drawStill({value:1000}, {value:1250}), Flow);
    expect(handoverChange(state, {value:1400}, true)).toBe(state);
    expect(handoverDrawn(state, {value:1400}, true)).toEqual({Flow, from:{value:1000}, to:{value:1400}});
  });
  it('counts a changed prefix or suffix as a change', () => {
    const prefixed = handoverLoaded(drawStill({value:6, prefix:'2/'}, {value:6, prefix:'3/'}), Flow);
    expect(handoverDrawn(prefixed, {value:6, prefix:'3/'}, true)).toEqual({Flow, from:{value:6, prefix:'2/'}, to:{value:6, prefix:'3/'}});
    const suffixed = handoverLoaded(drawStill({value:12, suffix:'%'}, {value:12, suffix:' posts'}), Flow);
    expect(handoverDrawn(suffixed, {value:12, suffix:' posts'}, true)).toEqual({Flow, from:{value:12, suffix:'%'}, to:{value:12, suffix:' posts'}});
  });
  it('shows the new figure still when the digits fail to load, and holds again on the next change', () => {
    let state = handoverFailed(drawStill({value:1000}, {value:1250}));
    expect(handoverDrawn(state, {value:1250}, true)).toEqual({still:{value:1250}});
    state = handoverChange(state, {value:1300}, true);
    expect(state.held).toEqual({value:1250});
  });
  it('changes at once, with nothing held, when the figure may not roll', () => {
    const state = handoverChange(handoverStart<Digits>({value:1000}), {value:1250}, false);
    expect(state.held).toBeNull();
    expect(handoverDrawn(state, {value:1250}, false)).toEqual({still:{value:1250}});
  });
  it('draws still text in Arabic even once the digits are in', () => {
    const state = handoverLoaded(drawStill({value:1000}, {value:1250}), Flow);
    expect(handoverDrawn(state, {value:1250}, false)).toEqual({still:{value:1250}});
  });
});

describe('a figure that loads the digits after it first draws', () => {
  it('changes still before the digits arrive, and rolls only the changes after', () => {
    let state = handoverStart<Digits>({value:10});
    state = handoverChange(state, {value:11}, false);
    expect(state.held).toBeNull();
    expect(handoverDrawn(state, {value:11}, true)).toEqual({still:{value:11}});
    state = handoverLoaded(state, Flow);
    expect(handoverDrawn(state, {value:11}, true)).toEqual({Flow, from:{value:11}, to:{value:11}});
    expect(handoverDrawn(state, {value:12}, true)).toEqual({Flow, from:{value:11}, to:{value:12}});
  });
  it('keeps the first digits when they arrive twice', () => {
    const state = handoverLoaded(handoverStart<'a'|'b'>({value:1}), 'a');
    expect(handoverLoaded(state, 'b')).toBe(state);
  });
});
