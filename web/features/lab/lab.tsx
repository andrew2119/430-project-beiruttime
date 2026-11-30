'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { Check, FlaskConical, X } from 'lucide-react';
import { Button, Card, Input, Segmented } from '@beirut-time/ui/foundation';
import type { Locale } from '@/lib/i18n';
import { useLocale, useLocaleChange } from '@/shell/locale-context';
import { switchLocale } from '@/shell/foundation/locale-control';
import { sampleTabHref, useHeldSampleTab } from '@/features/identity/sample-accounts';
import { LIVE_POPUP_SHOWN, type LivePopupShown } from '@/features/live-deals/popup-event';
import { LAB_COPY } from './copy';
import { forgetLabKey, keepLabKey, readLabKey, useLabKey } from './key';
import { actionDoes, barePath, currentStep, popupDoes, readProgress, restart, routeDoes, seatFits, setHidden, tick, useProgress } from './progress';
import { hearLabSignals } from './signal';
import { reviewItems, tourSteps } from './tour';
import type { LabStep, ReviewItem, SampleSeat } from './types';
import './lab.css';

type Copy = (typeof LAB_COPY)[Locale];

/** The demo Lab: a small launcher on every page that opens the Lab tools, and the
 * "How to try it" panel that walks the class through the site one step at a time.
 * It is drawn only on the demo copy (see ./demo-lab.tsx). */
export function Lab() {
  const locale = useLocale();
  const t = LAB_COPY[locale];
  const progress = useProgress();
  const held = useHeldSampleTab();
  const pathname = usePathname();
  const [bar, setBar] = useState(false);
  const barId = useId();

  // A step ticks when its page is reached (a page change or a load), never just because it
  // became the current step while this tab already showed that page.
  const seat = useRef<SampleSeat | null>(held);
  useEffect(() => { seat.current = held; }, [held]);
  useEffect(() => {
    if (!pathname) return;
    const step = currentStep(tourSteps, readProgress());
    if (step && seatFits(step, seat.current) && routeDoes(step, barePath(pathname))) tick(tourSteps, step.id);
  }, [pathname]);
  useEffect(() => {
    const hear = (event: Event) => {
      const kind = (event as CustomEvent<LivePopupShown>).detail?.kind;
      const step = currentStep(tourSteps, readProgress());
      if (kind && step && popupDoes(step, kind)) tick(tourSteps, step.id);
    };
    window.addEventListener(LIVE_POPUP_SHOWN, hear);
    return () => window.removeEventListener(LIVE_POPUP_SHOWN, hear);
  }, []);
  // An action ticks its step only in the tab of the person the step is for, so the rival's bid
  // never ticks the buyer's bid step.
  useEffect(() => hearLabSignals(action => {
    const step = currentStep(tourSteps, readProgress());
    if (step && seatFits(step, seat.current) && actionDoes(step, action)) tick(tourSteps, step.id);
  }), []);

  return <div className="lab" dir={locale === 'ar' ? 'rtl' : 'ltr'} lang={locale} data-lab="">
    {!progress.hidden && <TourPanel t={t} locale={locale}/>}
    {bar && <LabBar id={barId} t={t} locale={locale} onClose={() => setBar(false)}/>}
    <Button raised size="sm" className="lab-launcher" aria-expanded={bar} aria-controls={barId} aria-label={bar ? t.closeBar : t.openBar} onClick={() => setBar(open => !open)}>
      <FlaskConical aria-hidden="true"/>{t.lab}
    </Button>
  </div>;
}

/** Opens a page in a new sample tab, already signed in as the right person. The link is built
 * only at the click, so the kit key never sits in a link address on the page, where a hover
 * preview or "copy link" would show it. */
function openSeat(locale: Locale, sample: SampleSeat, path: string) {
  const key = readLabKey();
  if (key) window.open(sampleTabHref(locale, sample.set, sample.role, key, path), '_blank', 'noopener,noreferrer');
}

function OpenAs({ t, locale, sample, path, label }: { t: Copy; locale: Locale; sample: SampleSeat; path: string; label: string }) {
  const key = useLabKey();
  return <div className="lab-open">
    <p className="lab-seat">{t.signedInAs} {t.roles[sample.role]}</p>
    {key
      ? <Button raised size="sm" aria-label={`${label}: ${t.open}`} onClick={() => openSeat(locale, sample, path)}>{t.open}</Button>
      : <p role="status" className="lab-note">{t.keyNeeded}</p>}
  </div>;
}

function TourPanel({ t, locale }: { t: Copy; locale: Locale }) {
  const progress = useProgress();
  const current = currentStep(tourSteps, progress);
  const titleId = useId();
  const at = current ? tourSteps.indexOf(current) + 1 : tourSteps.length;
  return <section className="lab-panel" aria-labelledby={titleId}>
    <header className="lab-panel-head">
      <h2 id={titleId}>{t.howTo}</h2>
      <span className="lab-count">{t.step(at, tourSteps.length)}</span>
      <Button raised size="icon-sm" variant="ghost" className="lab-close" aria-label={t.hideHowTo} onClick={() => setHidden(true)}><X aria-hidden="true"/></Button>
    </header>
    <ol className="lab-dots" aria-hidden="true">
      {tourSteps.map((step, index) => <li key={step.id} data-state={stateOf(step, current, progress.done)}>{index + 1}</li>)}
    </ol>
    {current === null
      ? <p className="lab-line" role="status">{t.allDone}</p>
      : <ol className="lab-steps">
        {tourSteps.map((step, index) => <TourStep key={step.id} t={t} locale={locale} step={step} number={index + 1} state={stateOf(step, current, progress.done)}/>)}
      </ol>}
  </section>;
}

type StepState = 'done' | 'now' | 'later';
function stateOf(step: LabStep, current: LabStep | null, done: readonly string[]): StepState {
  return done.includes(step.id) ? 'done' : step === current ? 'now' : 'later';
}

function TourStep({ t, locale, step, number, state }: { t: Copy; locale: Locale; step: LabStep; number: number; state: StepState }) {
  return <li className="lab-step" data-state={state} aria-current={state === 'now' ? 'step' : undefined}>
    <span className="lab-step-number" aria-hidden="true">{state === 'done' ? <Check/> : number}</span>
    <div className="lab-step-body">
      <h3>{step.title[locale]}{state === 'done' && <span className="lab-visually-hidden"> ({t.done})</span>}</h3>
      {state === 'now' && <>
        <p className="lab-line">{step.line[locale]}</p>
        <OpenAs t={t} locale={locale} sample={step.sample} path={step.path} label={step.title[locale]}/>
      </>}
    </div>
  </li>;
}

function LabBar({ id, t, locale, onClose }: { id: string; t: Copy; locale: Locale; onClose: () => void }) {
  const progress = useProgress();
  const changeLocale = useLocaleChange();
  const [review, setReview] = useState(false);
  const reviewId = useId();
  return <section id={id} className="lab-bar" aria-label={t.bar}>
    <div className="lab-bar-row">
      <Button raised size="sm" onClick={() => setHidden(!progress.hidden)}>{progress.hidden ? t.showHowTo : t.hideHowTo}</Button>
      <Button raised size="sm" aria-expanded={review} aria-controls={reviewId} onClick={() => setReview(open => !open)}>{t.review}</Button>
      <Button raised size="sm" onClick={restart}>{t.restart}</Button>
      <Segmented label={t.language} locale={locale} value={locale} options={[{ value: 'en', label: 'English' }, { value: 'ar', label: 'العربية' }]}
        onValueChange={next => { if (next === 'en' || next === 'ar') switchLocale(changeLocale, next); }}/>
      <Button raised size="icon-sm" variant="ghost" className="lab-close" aria-label={t.closeBar} onClick={onClose}><X aria-hidden="true"/></Button>
    </div>
    <KeyField t={t}/>
    {review && <div id={reviewId} className="lab-review">
      <p className="lab-line">{t.reviewIntro}</p>
      <ul className="lab-review-list">{reviewItems.map(item => <ReviewEntry key={item.id} t={t} locale={locale} item={item}/>)}</ul>
    </div>}
  </section>;
}

function ReviewEntry({ t, locale, item }: { t: Copy; locale: Locale; item: ReviewItem }) {
  return <li><Card className="lab-review-entry">
    <h3>{item.title[locale]}</h3>
    <p className="lab-line">{item.line[locale]}</p>
    <OpenAs t={t} locale={locale} sample={item.sample} path={item.path} label={item.title[locale]}/>
  </Card></li>;
}

function KeyField({ t }: { t: Copy }) {
  const key = useLabKey();
  const [typed, setTyped] = useState('');
  const [bad, setBad] = useState(false);
  if (key) return <div className="lab-key"><p role="status" className="lab-note">{t.keyHeld}</p><Button raised size="sm" variant="outline" onClick={forgetLabKey}>{t.keyForget}</Button></div>;
  return <form className="lab-key" onSubmit={event => { event.preventDefault(); const kept = keepLabKey(typed); setBad(!kept); if (kept) setTyped(''); }}>
    <Input type="password" autoComplete="off" label={t.key} hint={t.keyHint} error={bad ? t.keyBad : undefined} value={typed} onValueChange={value => { setTyped(value); setBad(false); }}/>
    <Button raised size="sm" type="submit">{t.keySave}</Button>
  </form>;
}
