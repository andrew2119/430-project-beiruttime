'use client';

import { useEffect, useState, type ComponentType } from 'react';
import type { NumberFlowProps } from '@number-flow/react';
import { prefersReducedMotion } from '../motion-tokens';
import { cn } from '../utils';
import { handoverChange, handoverDrawn, handoverFailed, handoverLoaded, handoverStart, type Drawn, type Figure, type Handover } from './figure-handover';
import { numberFormatter } from './numbers';

type Locale = 'en'|'ar';
/** Rolling digits draw standard or compact notation only, so the format
 * leaves out scientific and engineering notation. */
type NumberOptions = Omit<Intl.NumberFormatOptions,'numberingSystem'|'notation'> & {notation?:'standard'|'compact'};
export type NumberFlowValueProps = {value:number; locale:Locale; prefix?:string; suffix?:string; format?:NumberOptions; className?:string};
type Flow = ComponentType<NumberFlowProps>;

let flowRequest:Promise<Flow>|null = null;
/** One shared request for the rolling digits; a failed request is tried
 * again by the next change. */
function loadFlow():Promise<Flow> {
  flowRequest ??= import('@number-flow/react').then(module => module.default as Flow, failure => {flowRequest = null;throw failure;});
  return flowRequest;
}
/** Rolling digits read western digits only, so Arabic-Indic figures, like a
 * reduced-motion preference, keep the still figure. */
const canRoll = (locale:Locale) => locale === 'en' && !prefersReducedMotion();

/** The figure at rest, drawn as the rolling digits draw it before they run:
 * one run inside the host, so nothing moves when they take over. */
function Still({shown, locale, format, className}: {shown:Figure; locale:Locale; format?:NumberOptions; className?:string}) {
  return <span className={cn('bt-number-flow', className)} dir={locale === 'en' ? 'ltr' : undefined}><span className="bt-number-flow-run">{`${shown.prefix ?? ''}${numberFormatter(locale,format).format(shown.value)}${shown.suffix ?? ''}`}</span></span>;
}
/** Mounts at the figure already on screen, then is handed the current one, so
 * the hand-over from the still text is invisible and the change rolls. The
 * digits are named with the same words the still text reads. */
function Rolling({Flow, from, to, format, className}: {Flow:Flow; from:Figure; to:Figure; format?:NumberOptions; className?:string}) {
  const [shown, setShown] = useState(from);
  const {value, prefix, suffix} = to;
  useEffect(() => {
    const frame = requestAnimationFrame(() => setShown({value, prefix, suffix}));
    return () => cancelAnimationFrame(frame);
  }, [value, prefix, suffix]);
  return <Flow value={shown.value} locales="en" format={format} prefix={shown.prefix} suffix={shown.suffix} className={cn('bt-number-flow', className)} aria-label={`${shown.prefix ?? ''}${numberFormatter('en',format).format(shown.value)}${shown.suffix ?? ''}`}/>;
}
function Drawing({drawn, locale, format, className}: {drawn:Drawn<Flow>; locale:Locale; format?:NumberOptions; className?:string}) {
  if ('Flow' in drawn) return <Rolling Flow={drawn.Flow} from={drawn.from} to={drawn.to} format={format} className={className}/>;
  return <Still shown={drawn.still} locale={locale} format={format} className={className}/>;
}

/** A figure that stays plain text until its value, prefix or suffix first
 * changes. It then holds the figure on screen while the rolling digits load,
 * takes over from it and rolls to the new one, and keeps rolling while it
 * stays mounted. When the digits fail to load, the new figure shows still. */
export function NumberFlowStill({value, locale, prefix, suffix, format, className}:NumberFlowValueProps) {
  const figure:Figure = {value, prefix, suffix};
  const [state, setState] = useState<Handover<Flow>>(() => handoverStart(figure));
  const next = handoverChange(state, figure, canRoll(locale));
  if (next !== state) setState(next);
  const held = next.held;
  useEffect(() => {
    if (!held) return;
    let live = true;
    loadFlow().then(Flow => {if (live) setState(now => handoverLoaded(now, Flow));}, () => {if (live) setState(now => handoverFailed(now));});
    return () => {live = false;};
  }, [held]);
  return <Drawing drawn={handoverDrawn(next, figure, locale === 'en')} locale={locale} format={format} className={className}/>;
}

/** A figure that loads the rolling digits after it first draws: plain text
 * until they arrive, then every later change rolls. */
export function NumberFlowLazy({value, locale, prefix, suffix, format, className}:NumberFlowValueProps) {
  const figure:Figure = {value, prefix, suffix};
  const [state, setState] = useState<Handover<Flow>>(() => handoverStart(figure));
  const next = handoverChange(state, figure, false);
  if (next !== state) setState(next);
  const loaded = next.flow !== null;
  useEffect(() => {
    if (loaded || !canRoll(locale)) return;
    let live = true;
    loadFlow().then(Flow => {if (live) setState(now => handoverLoaded(now, Flow));}, () => undefined);
    return () => {live = false;};
  }, [loaded, locale]);
  return <Drawing drawn={handoverDrawn(next, figure, locale === 'en')} locale={locale} format={format} className={className}/>;
}
