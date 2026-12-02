'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronLeft, ChevronRight, ListTree, X } from 'lucide-react';
import { Button } from '@beirut-time/ui/foundation';
import type { Locale } from '@/lib/i18n';
import type { SampleSet } from '@/features/identity/sample-accounts';
import { LAB_COPY } from './copy';
import { labChapters, labPitch } from './chapters';
import { setHidden, useProgress } from './progress';
import { standAt, type SwapOutcome } from './presenter';
import { tourSteps } from './tour';
import { guest, type LabStep } from './types';

type Copy = (typeof LAB_COPY)[Locale]['presenter'];

const chapterOf = (step: LabStep) => labChapters.find(chapter => chapter.stepIds.includes(step.id)) ?? null;

/** Whether a key press comes from a box the presenter is typing in: the arrows and Page keys then belong to it. */
function typing(target: EventTarget | null): boolean {
  const element = target instanceof HTMLElement ? target : null;
  if (!element) return false;
  return element.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(element.tagName) || element.closest('[contenteditable=""], [contenteditable="true"]') !== null;
}

/** The floating presenter panel of one-tab mode: the step, the person, what to press, what to say,
 * and a big Next and Back. Next signs this same tab in as the step's person and opens the page. */
export function PresenterPanel({ locale, set }: { locale: Locale; set: SampleSet }) {
  const t = LAB_COPY[locale];
  const p = t.presenter;
  const progress = useProgress();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<SwapOutcome | null>(null);
  const [list, setList] = useState(false);
  const titleId = useId();
  const listId = useId();
  const total = tourSteps.length;
  const at = progress.at;
  const shown = at ?? 0;
  const step = tourSteps[shown]!;
  const chapter = chapterOf(step);
  const working = useRef(false);

  const go = async (index: number) => {
    if (working.current || index < 0 || index >= total) return;
    working.current = true; setBusy(true); setProblem(null);
    try {
      const outcome = await standAt(tourSteps, index, set, path => router.push(`/${locale}${path}`));
      if (outcome !== 'ok') setProblem(outcome);
    } finally { working.current = false; setBusy(false); }
  };
  const goRef = useRef(go);
  goRef.current = go;
  const atRef = useRef(at);
  atRef.current = at;
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || typing(event.target)) return;
      const forward = event.key === 'ArrowRight' || event.key === 'PageDown';
      const backward = event.key === 'ArrowLeft' || event.key === 'PageUp';
      if (!forward && !backward) return;
      event.preventDefault();
      const here = atRef.current;
      if (forward) void goRef.current(here === null ? 0 : here + 1);
      else if (here !== null) void goRef.current(here - 1);
    };
    window.addEventListener('keydown', press);
    return () => window.removeEventListener('keydown', press);
  }, []);

  const finished = at !== null && at >= total - 1;
  return <section className="lab-panel lab-presenter" aria-labelledby={titleId} data-presenter="">
    <header className="lab-panel-head">
      <h2 id={titleId}>{t.howTo}</h2>
      <span className="lab-count" data-presenter-count="">{t.step(shown + 1, total)}</span>
      <Button raised size="icon-sm" variant="ghost" className="lab-close" aria-label={t.hideHowTo} onClick={() => setHidden(true)}><X aria-hidden="true"/></Button>
    </header>
    {at === null ? <Start p={p} chapters={labChapters} locale={locale}/> : <Banner p={p} step={step} locale={locale} chapterTitle={chapter?.title[locale] ?? null} why={chapter?.why[locale] ?? null}/>}
    <div className="lab-presenter-moves">
      <span data-presenter-back="">
        <Button raised className="lab-big" variant="outline" disabled={busy || at === null || at === 0} onClick={() => void go((at ?? 0) - 1)}>
          <ChevronLeft aria-hidden="true"/>{p.back}
        </Button>
      </span>
      <span data-presenter-next="">
        <Button raised className="lab-big" disabled={busy || finished} onClick={() => void go(at === null ? 0 : at + 1)}>
          {at === null ? p.start : p.next}<ChevronRight aria-hidden="true"/>
        </Button>
      </span>
    </div>
    <p role="status" className="lab-note" data-presenter-status="">
      {busy ? p.working : problem === 'no-key' ? p.noKey : problem === 'refused' ? p.refused : problem === 'failed' ? p.failed : finished ? p.finished : ''}
    </p>
    <span data-presenter-steps-toggle="" className="lab-presenter-toggle">
      <Button raised size="sm" variant="ghost" aria-expanded={list} aria-controls={listId} onClick={() => setList(open => !open)}>
        <ListTree aria-hidden="true"/>{list ? p.hideList : p.stepList}
      </Button>
    </span>
    {list && <StepList id={listId} locale={locale} at={at} busy={busy} done={progress.done} onJump={index => { setList(false); void go(index); }}/>}
    <p className="lab-seat">{p.keys}</p>
  </section>;
}

function Start({ p, chapters, locale }: { p: Copy; chapters: typeof labChapters; locale: Locale }) {
  return <div className="lab-presenter-start" data-presenter-start="">
    <p className="lab-line">{labPitch[locale]}</p>
    <h3>{p.startTitle}</h3>
    <ol className="lab-chapters">{chapters.map(chapter => <li key={chapter.id}><strong>{chapter.title[locale]}</strong><span className="lab-line">{chapter.why[locale]}</span></li>)}</ol>
  </div>;
}

function Banner({ p, step, locale, chapterTitle, why }: { p: Copy; step: LabStep; locale: Locale; chapterTitle: string | null; why: string | null }) {
  const who = step.sample === guest ? null : LAB_COPY[locale].roles[step.sample.role];
  const name = step.sample === guest ? '' : p.names[step.sample.role];
  return <div className="lab-presenter-step" data-presenter-step={step.id}>
    {chapterTitle && <div className="lab-chapter"><span className="lab-chapter-title">{p.chapter}: {chapterTitle}</span>{why && <span className="lab-line">{why}</span>}</div>}
    <h3>{step.title[locale]}</h3>
    <p className="lab-now" data-presenter-now="">{who ? p.now(who, name) : p.nowGuest}</p>
    <p className="lab-line" data-presenter-line="">{step.line[locale]}</p>
    <ul className="lab-frame">
      <li>{who ? p.opensAs(who) : p.opensAsGuest}</li>
      <li>{step.press ? p.press(step.press[locale]) : p.lookOnly}{step.fill ? ` ${p.pressFill}` : ''}</li>
      <li>{p.green}</li>
    </ul>
    {step.see && <p className="lab-line" data-presenter-see=""><strong>{p.see}:</strong> {step.see[locale]}</p>}
    {step.say && <p className="lab-line" data-presenter-say=""><strong>{p.say}:</strong> {step.say[locale]}</p>}
  </div>;
}

function StepList({ id, locale, at, busy, done, onJump }: { id: string; locale: Locale; at: number | null; busy: boolean; done: readonly string[]; onJump: (index: number) => void }) {
  return <div id={id} className="lab-presenter-list" data-presenter-steps="">
    {labChapters.map(chapter => <div key={chapter.id} className="lab-presenter-chapter">
      <h3>{chapter.title[locale]}</h3>
      <ol>{chapter.stepIds.map(stepId => {
        const index = tourSteps.findIndex(step => step.id === stepId);
        const step = tourSteps[index];
        if (!step) return null;
        return <li key={stepId} data-presenter-jump={stepId} data-state={done.includes(stepId) ? 'done' : undefined}>
          <Button raised size="sm" variant={index === at ? 'default' : 'ghost'} className="lab-jump" aria-current={index === at ? 'step' : undefined} disabled={busy} onClick={() => onJump(index)}>
            <span className="lab-step-number" aria-hidden="true">{index + 1}</span>{step.title[locale]}
          </Button>
        </li>;
      })}</ol>
    </div>)}
  </div>;
}
