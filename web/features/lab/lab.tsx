'use client';
import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Check, FlaskConical, X } from 'lucide-react';
import { Button, Card, ImageFrame, Segmented, Switch } from '@beirut-time/ui/foundation';
import type { Locale } from '@/lib/i18n';
import { useLocale, useLocaleChange } from '@/shell/locale-context';
import { switchLocale } from '@/shell/foundation/locale-control';
import { heldSampleTab, releaseSampleTab, sampleFragment, useHeldSampleTab } from '@/features/identity/sample-accounts';
import { openSessionSlot, useSession } from '@/features/identity/session';
import { LIVE_POPUP_SHOWN, type LivePopupShown } from '@/features/live-deals/popup-event';
import { LAB_COPY } from './copy';
import { readLabKey, useLabKey } from './key';
import { answerSeat, goToSeat, labDrawn, seatId } from './seats';
import { backStep, mockPath, nextStep, setPresenting, showStep, usePresenting } from './presenting';
import { actionDoes, barePath, currentStep, openStep, orderOf, popupDoes, readProgress, restart, routeDoes, seatFits, setHidden, skip, stepPath, tick, useProgress, type Progress } from './progress';
import { hearLabSignals } from './signal';
import { labChapters } from './chapters';
import { reviewItemsFor, tourFor } from './tour';
import { draftStepId, ensureRunDraft, readStoryRun, startStoryRun, useStoryRun } from './run';
import { ApiError } from '@/lib/api/client';
import { guest, type LabStep, type ReviewItem, type SampleSeat, type StepPerson } from './types';
import './lab.css';

type Copy = (typeof LAB_COPY)[Locale];

/** The demo Lab: a small launcher on every page that opens the Lab tools, and the
 * "How to try it" panel that walks the class through the site one step at a time.
 * It is drawn only on the demo copy (see ./demo-lab.tsx). */
export function Lab() {
  const locale = useLocale();
  const t = LAB_COPY[locale];
  const progress = useProgress();
  const presenting = usePresenting();
  const held = useHeldSampleTab();
  const pathname = usePathname();
  // The kit page is where the presenter starts: arriving there opens the panel, and its X still
  // closes it. The Lab tools stay shut until asked for, since they float over the page. A sample
  // tab that is still signing in is on the same page but is no kit.
  const onKit = held === null && barePath(pathname ?? '') === '/sample-tabs';
  // The first draw reads no sample tab even in one, so the stored tab and the address decide.
  useLayoutEffect(() => { if (onKit && kitHere()) setHidden(false); }, [onKit]);
  const [bar, setBar] = useState(false);
  const barId = useId();
  useSeatAnswer(held, pathname, locale);
  useEffect(labDrawn, []);

  // A step ticks when its page is reached (a page change or a load), never just because it
  // became the current step while this tab already showed that page.
  const seat = useRef<SampleSeat | null>(held);
  useEffect(() => { seat.current = held; }, [held]);
  useEffect(() => {
    if (!pathname) return;
    const step = currentStep(tourFor(readStoryRun()), readProgress());
    const path = barePath(pathname);
    if (step && seatFits(step, seat.current) && routeDoes(step, path)) tick(tourFor(readStoryRun()), step.id, orderOf(step, path));
  }, [pathname]);
  useEffect(() => {
    const hear = (event: Event) => {
      const kind = (event as CustomEvent<LivePopupShown>).detail?.kind;
      const step = currentStep(tourFor(readStoryRun()), readProgress());
      if (kind && step && popupDoes(step, kind)) tick(tourFor(readStoryRun()), step.id);
    };
    window.addEventListener(LIVE_POPUP_SHOWN, hear);
    return () => window.removeEventListener(LIVE_POPUP_SHOWN, hear);
  }, []);
  // An action ticks its step only in the tab of the person the step is for, so the rival's bid
  // never ticks the buyer's bid step.
  useEffect(() => hearLabSignals(action => {
    const step = currentStep(tourFor(readStoryRun()), readProgress());
    if (step && seatFits(step, seat.current) && actionDoes(step, action)) tick(tourFor(readStoryRun()), step.id);
  }), []);

  // The panel shrinks with its X and opens again with one click beside the launcher.
  const panel = !progress.hidden;
  return <div className="lab" dir={locale === 'ar' ? 'rtl' : 'ltr'} lang={locale} data-lab="">
    {/* The panel and the tools bar share one floating dock, so the panel always ends where the bar
        begins and nothing has to measure the bar. */}
    {panel && presenting.on && <Stage t={t} locale={locale}/>}
    {(panel || bar) && <div className="lab-dock">
      {panel && <TourPanel t={t} locale={locale}/>}
      {bar && <LabBar id={barId} t={t} locale={locale} onClose={() => setBar(false)}/>}
    </div>}
    <div className="lab-launch-row">
      <Button raised size="sm" className="lab-launcher" aria-expanded={bar} aria-controls={barId} aria-label={bar ? t.closeBar : t.openBar} onClick={() => setBar(!bar)}>
        <FlaskConical aria-hidden="true"/>{t.lab}
      </Button>
      {!panel && <Button raised size="sm" variant="outline" className="lab-reopen" onClick={() => setHidden(false)}>{t.showHowTo}</Button>}
    </div>
  </div>;
}

/** Whether this tab is the kit as it stands now: a sample tab holds its seat, or still carries
 * it in the address until its first effect stores it, while the kit link names no seat. */
function kitHere(): boolean {
  return heldSampleTab() === null && sampleFragment(window.location.hash).role === null;
}

/** In a sample tab, answers for its person: a step button for this person in any tab of the
 * browser brings this tab to the step's page instead of opening (and signing in) another. A
 * tab still signing in answers too, and goes once it has signed in and left the kit page. */
function useSeatAnswer(held: SampleSeat | null, pathname: string | null, locale: Locale) {
  const router = useRouter();
  const waiting = useRef<string | null>(null);
  const place = useRef({ pathname, locale });
  const go = useRef(() => {
    const { pathname: now, locale: language } = place.current;
    if (waiting.current === null || barePath(now ?? '') === '/sample-tabs') return;
    const path = waiting.current;
    waiting.current = null;
    if (barePath(now ?? '') !== path) router.push(`/${language}${path}`);
  });
  useEffect(() => { place.current = { pathname, locale }; go.current(); }, [pathname, locale]);
  const set = held?.set, role = held?.role;
  useEffect(() => {
    if (!set || !role) return;
    return answerSeat({ set, role }, path => { waiting.current = path; go.current(); });
  }, [set, role]);
}

/** Takes the right person to a page: in this tab when it is that person's tab, in their open
 * tab when there is one, else in a new tab that signs in once. The address with the kit key is
 * built only at the click, so the key never sits in a link on the page, where a hover preview
 * or "copy link" would show it. */
function useOpenSeat(locale: Locale) {
  const held = useHeldSampleTab();
  const router = useRouter();
  return (sample: SampleSeat, path: string) => {
    if (held && seatId(held) === seatId(sample)) router.push(`/${locale}${path}`);
    else void goToSeat(locale, sample, path, readLabKey());
  };
}

/** Makes this tab a guest for a step anyone can do. A person's tab forgets its seat, so it no
 * longer answers that person's steps, and a signed-in tab takes a fresh slot of its own with
 * nobody in it: a sample tab's old slot is signed out, while the shared sign-in other tabs use
 * stays as it is. A tab that is already a guest is left alone. */
async function leaveAsGuest(signedIn: boolean) {
  if (!signedIn && heldSampleTab() === null) return;
  releaseSampleTab();
  await openSessionSlot();
}

/** Names the person a step or review entry runs as, with the button that opens its page as
 * that person. A step with no sign-in opens in this tab as a guest and needs no kit key.
 * `onOpen` runs as the button is pressed, before the page opens. */
function OpenAs({ t, locale, sample, path, label, onOpen }: { t: Copy; locale: Locale; sample: StepPerson; path: string; label: string; onOpen?: () => void }) {
  const key = useLabKey();
  const open = useOpenSeat(locale);
  const router = useRouter();
  const session = useSession();
  if (sample === guest) return <div className="lab-open">
    <p className="lab-seat">{t.guest}</p>
    <Button raised size="sm" aria-label={`${label}: ${t.open}`} onClick={() => { onOpen?.(); void leaveAsGuest(session !== null).then(() => router.push(`/${locale}${path}`)).catch(() => undefined); }}>{t.open}</Button>
  </div>;
  return <div className="lab-open">
    <p className="lab-seat">{t.signedInAs} {t.roles[sample.role]}</p>
    {key
      ? <Button raised size="sm" aria-label={`${label}: ${t.open}`} onClick={() => { onOpen?.(); open(sample, path); }}>{t.open}</Button>
      : <p role="status" className="lab-note">{t.keyNeeded}</p>}
  </div>;
}

type Start = 'idle' | 'busy' | 'later' | 'failed' | 'nokey';

/** The button that starts the story over: a fresh run of sample people and records, the tour back at
 * step 1. A busy or failed answer says so in plain words and keeps the old story. */
function StartStory({ t }: { t: Copy }) {
  const [start, setStart] = useState<Start>('idle');
  const begin = async () => {
    setStart('busy');
    try {
      const run = await startStoryRun();
      if (run) { restart(); setStart('idle'); } else setStart(readLabKey() ? 'failed' : 'nokey');
    } catch (error) {
      setStart(error instanceof ApiError && error.status === 429 ? 'later' : 'failed');
    }
  };
  const note = start === 'busy' ? t.settingUp : start === 'later' ? t.startLater : start === 'failed' ? t.startFailed : start === 'nokey' ? t.keyNeeded : null;
  const again = start === 'later' || start === 'failed';
  return <div className="lab-start">
    <Button raised size="sm" disabled={start === 'busy'} aria-busy={start === 'busy'} onClick={() => void begin()}>{again ? t.retry : t.start}</Button>
    {note && <p role="status" className="lab-note">{note}</p>}
  </div>;
}

function TourPanel({ t, locale }: { t: Copy; locale: Locale }) {
  const progress = useProgress();
  const presenting = usePresenting();
  const tourSteps = tourFor(useStoryRun());
  const current = currentStep(tourSteps, progress);
  // The step whose button was pressed last keeps its line in view, even once its page ticked it.
  const opened = tourSteps.find(step => step.id === progress.opened) ?? null;
  const titleId = useId();
  const at = current ? tourSteps.indexOf(current) + 1 : tourSteps.length;
  return <section className="lab-panel" aria-labelledby={titleId}>
    <header className="lab-panel-head">
      <h2 id={titleId}>{t.howTo}</h2>
      <span className="lab-count">{t.step(at, tourSteps.length)}</span>
      <Button raised size="icon-sm" variant="ghost" className="lab-close" aria-label={t.hideHowTo} onClick={() => setHidden(true)}><X aria-hidden="true"/></Button>
    </header>
    <StartStory t={t}/>
    <Switch className="lab-presenting-switch" label={t.presenting} checked={presenting.on} onCheckedChange={setPresenting}/>
    {presenting.on ? <PresentingView t={t} locale={locale} steps={tourSteps}/> : <>
    <ol className="lab-dots" aria-hidden="true">
      {tourSteps.map((step, index) => <li key={step.id} data-state={stateOf(step, current, progress)}>{index + 1}</li>)}
    </ol>
    {current === null && <p className="lab-line" role="status">{t.allDone}</p>}
    {(current !== null || opened !== null) && <ol className="lab-steps">
      {tourSteps.map((step, index) => {
        const chapter = labChapters.find(entry => entry.stepIds[0] === step.id);
        return <Fragment key={step.id}>
          {chapter && <li className="lab-chapter"><div role="heading" aria-level={3}>{chapter.title[locale]}</div><p className="lab-line">{chapter.why[locale]}</p></li>}
          <TourStep t={t} locale={locale} steps={tourSteps} step={step} number={index + 1} state={stateOf(step, current, progress)} opened={step === opened}/>
        </Fragment>;
      })}
    </ol>}
    </>}
  </section>;
}

/** The presenter's view: every step one press away, in any order, each as a picture of its screen
 * with the step's own line to say. It sends nothing and leaves the real progress alone. */
function PresentingView({ t, locale, steps }: { t: Copy; locale: Locale; steps: readonly LabStep[] }) {
  const { at: stored } = usePresenting();
  const at = Math.min(stored, steps.length - 1);
  return <div className="lab-presenting">
    <div className="lab-presenting-nav">
      <Button raised size="sm" disabled={at === 0} onClick={() => backStep(steps)}>{t.back}</Button>
      <span className="lab-count">{t.step(at + 1, steps.length)}</span>
      <Button raised size="sm" disabled={at === steps.length - 1} onClick={() => nextStep(steps)}>{t.next}</Button>
    </div>
    <ol className="lab-presenting-steps" aria-label={t.pickStep}>
      {steps.map((entry, index) => <li key={entry.id}>
        <Button raised size="icon-sm" className="lab-presenting-step" aria-current={index === at ? 'step' : undefined} aria-label={`${index + 1}. ${entry.title[locale]}`} onClick={() => showStep(steps, index)}>{index + 1}</Button>
      </li>)}
    </ol>
  </div>;
}

/** The step's picture, large, over the page beside the panel, with the step's number, title and
 * line to say and its own Back and Next. It shows only while presenting mode is on and the panel
 * is open, since the switch lives in the panel. */
function Stage({ t, locale }: { t: Copy; locale: Locale }) {
  const steps = tourFor(useStoryRun());
  const { at: stored } = usePresenting();
  const at = Math.min(stored, steps.length - 1);
  const step = steps[at]!;
  return <section className="lab-stage" aria-label={t.presenting} data-step={at + 1}>
    <header className="lab-stage-head">
      <Button raised size="sm" disabled={at === 0} onClick={() => backStep(steps)}>{t.back}</Button>
      <h2 className="lab-stage-title"><span className="lab-count">{t.step(at + 1, steps.length)}</span> {step.title[locale]}</h2>
      <Button raised size="sm" disabled={at === steps.length - 1} onClick={() => nextStep(steps)}>{t.next}</Button>
    </header>
    <div className="lab-stage-picture">
      <ImageFrame className="lab-mock" src={mockPath(at)} alt={step.title[locale]} width={1440} height={900} placeholder={null}/>
    </div>
    <p className="lab-stage-line">{step.line[locale]}</p>
  </section>;
}

type StepState = 'done' | 'skipped' | 'now' | 'later';
function stateOf(step: LabStep, current: LabStep | null, progress: Progress): StepState {
  if (progress.skipped.includes(step.id) && progress.done.includes(step.id)) return 'skipped';
  return progress.done.includes(step.id) ? 'done' : step === current ? 'now' : 'later';
}

function TourStep({ t, locale, steps, step, number, state, opened }: { t: Copy; locale: Locale; steps: readonly LabStep[]; step: LabStep; number: number; state: StepState; opened: boolean }) {
  const progress = useProgress();
  const run = useStoryRun();
  const [saveFirst, setSaveFirst] = useState(false);
  // In a fresh story, step 27 lists the run's own buyer's sample draft, so it is asked for once the step opens.
  const asks = step.id === draftStepId && run !== null && (state === 'now' || opened);
  const ask = () => {
    if (!run) return;
    void ensureRunDraft(run).then(answer => setSaveFirst(answer === 'later')).catch(() => setSaveFirst(false));
  };
  useEffect(() => {
    if (!asks || !run) return;
    let current = true;
    void ensureRunDraft(run).then(answer => { if (current) setSaveFirst(answer === 'later'); }).catch(() => { if (current) setSaveFirst(false); });
    return () => { current = false; };
  }, [asks, run]);
  return <li className="lab-step" data-state={state} data-opened={opened ? '' : undefined} aria-current={state === 'now' ? 'step' : undefined}>
    <span className="lab-step-number" aria-hidden="true">{state === 'done' || state === 'skipped' ? <Check/> : number}</span>
    <div className="lab-step-body">
      <h3>{step.title[locale]}{state === 'done' && <span className="lab-visually-hidden"> ({t.done})</span>}</h3>
      {state === 'skipped' && <p className="lab-note lab-skipped">{t.skipped}</p>}
      {(state === 'now' || opened) && <>
        <p className="lab-line">{step.line[locale]}</p>
        {step.press && <p className="lab-press">{t.press.replace('{button}', step.press[locale])}</p>}
        {step.happening && <p className="lab-happening"><strong>{t.happening}:</strong> {step.happening[locale]}</p>}
        <OpenAs t={t} locale={locale} sample={step.sample} path={stepPath(step, progress)} label={step.title[locale]} onOpen={() => { openStep(step.id); if (asks) ask(); }}/>
        {state === 'now' && <Button raised size="sm" onClick={() => skip(steps, step.id)}>{t.skip}</Button>}
        {asks && saveFirst && <p role="status" className="lab-note">{t.saveDesignFirst}</p>}
      </>}
    </div>
  </li>;
}

function LabBar({ id, t, locale, onClose }: { id: string; t: Copy; locale: Locale; onClose: () => void }) {
  const changeLocale = useLocaleChange();
  const [review, setReview] = useState(false);
  const reviewId = useId();
  const story = useStoryRun();
  return <section id={id} className="lab-bar" aria-label={t.bar}>
    <div className="lab-bar-row">
      <Button raised size="sm" aria-expanded={review} aria-controls={reviewId} onClick={() => setReview(open => !open)}>{t.review}</Button>
      <Button raised size="sm" onClick={restart}>{t.restart}</Button>
      <Segmented label={t.language} locale={locale} value={locale} options={[{ value: 'en', label: 'English' }, { value: 'ar', label: 'العربية' }]}
        onValueChange={next => { if (next === 'en' || next === 'ar') switchLocale(changeLocale, next); }}/>
      <Button raised size="icon-sm" variant="ghost" className="lab-close" aria-label={t.closeBar} onClick={onClose}><X aria-hidden="true"/></Button>
    </div>
    <KeyNote t={t}/>
    {review && <div id={reviewId} className="lab-review">
      <p className="lab-line">{t.reviewIntro}</p>
      <ul className="lab-review-list">{reviewItemsFor(story).map(item => <ReviewEntry key={item.id} t={t} locale={locale} item={item}/>)}</ul>
    </div>}
  </section>;
}

function ReviewEntry({ t, locale, item }: { t: Copy; locale: Locale; item: ReviewItem }) {
  const progress = useProgress();
  return <li><Card className="lab-review-entry">
    <h3>{item.title[locale]}</h3>
    <p className="lab-line">{item.line[locale]}</p>
    <OpenAs t={t} locale={locale} sample={item.sample} path={stepPath(item, progress)} label={item.title[locale]}/>
  </Card></li>;
}

/** Says only whether the kit key is here. The key arrives with the demo link itself: there is
 * nothing to type or paste. */
function KeyNote({ t }: { t: Copy }) {
  const key = useLabKey();
  return <p role="status" className="lab-note">{key ? t.keyHeld : t.keyNeeded}</p>;
}
