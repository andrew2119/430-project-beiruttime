/** A figure as it is read: the number with the words around it. */
export type Figure = {value:number; prefix?:string; suffix?:string};

/**
 * The hand-over from a still figure to the rolling digits.
 * `seen` is the figure last drawn; `held` is the figure kept on screen while
 * the digits load; `flow` is the loaded digits with the figure they mount at,
 * so the first roll starts where the still text stood.
 */
export type Handover<F> = {seen:Figure; held:Figure|null; flow:{Flow:F; from:Figure}|null};

/** What the figure draws now: still text, or the digits rolling from one figure to the next. */
export type Drawn<F> = {still:Figure} | {Flow:F; from:Figure; to:Figure};

export const sameFigure = (a:Figure, b:Figure) => a.value === b.value && a.prefix === b.prefix && a.suffix === b.suffix;

export function handoverStart<F>(figure:Figure):Handover<F> {
  return {seen:figure, held:null, flow:null};
}

/**
 * The figure drawn again. A changed value, prefix or suffix is a change; the
 * first change that can roll holds the figure shown so far until the digits
 * load. Once the digits are in, they take every change themselves.
 * The same state comes back when nothing changed.
 */
export function handoverChange<F>(state:Handover<F>, figure:Figure, rolls:boolean):Handover<F> {
  if (state.flow || sameFigure(state.seen, figure)) return state;
  return {seen:figure, held:state.held ?? (rolls ? state.seen : null), flow:null};
}

/** The digits arrived: they mount at the held figure, or at the figure on screen when nothing is held. */
export function handoverLoaded<F>(state:Handover<F>, Flow:F):Handover<F> {
  if (state.flow) return state;
  return {seen:state.seen, held:null, flow:{Flow, from:state.held ?? state.seen}};
}

/** The digits failed to load: the held figure lets go and the current one shows, still. */
export function handoverFailed<F>(state:Handover<F>):Handover<F> {
  return state.held ? {...state, held:null} : state;
}

/** Rolling digits read western digits only, so any other locale draws the still text. */
export function handoverDrawn<F>(state:Handover<F>, figure:Figure, rolls:boolean):Drawn<F> {
  if (state.flow && rolls) return {Flow:state.flow.Flow, from:state.flow.from, to:figure};
  return {still:state.held ?? figure};
}
