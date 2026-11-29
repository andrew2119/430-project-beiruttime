'use client';

import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import * as Primitive from '@radix-ui/react-dialog';
import { Button } from './button';
import { Dialog, DialogActions, DialogTitle, SurfaceFrame } from './dialog';

/** One yes-or-no question. The confirm button is raised destructive when the
 * answer destroys, cancels or withdraws something. */
export type ConfirmQuestion = {title:string; description?:string; confirmLabel:string; cancelLabel:string; destructive?:boolean};
type Asking = {question:ConfirmQuestion; answer:(yes:boolean)=>void};

/** Holds the one open question. A newer question, or the page leaving, answers
 * the older one with no, so no caller is left waiting. */
export function createConfirmQuestions(show:(question:ConfirmQuestion)=>void) {
  let asking:Asking|null = null;
  const answer = (yes:boolean) => {const current = asking;asking = null;current?.answer(yes);};
  const ask = (question:ConfirmQuestion) => new Promise<boolean>(resolve=>{answer(false);asking = {question,answer:resolve};show(question);});
  return {ask,answer,dispose:()=>answer(false)};
}

/** The one confirm window. `ask` opens it and resolves true for the confirm
 * button and false for cancel, Escape, a press outside, a newer question or
 * the page leaving. The question stays drawn while the window closes. */
export function useConfirm():[(question:ConfirmQuestion)=>Promise<boolean>, ReactNode] {
  const [open,setOpen] = useState(false);
  const [shown,setShown] = useState<ConfirmQuestion|null>(null);
  const [questions] = useState(()=>createConfirmQuestions(question=>{setShown(question);setOpen(true);}));
  useEffect(()=>questions.dispose,[questions]);
  const close = useCallback((yes:boolean)=>{setOpen(false);questions.answer(yes);},[questions]);
  const dialog = shown ? <ConfirmWindow open={open} question={shown} onAnswer={close}/> : null;
  return [questions.ask,dialog];
}

function ConfirmWindow({open,question,onAnswer}: {open:boolean; question:ConfirmQuestion; onAnswer:(yes:boolean)=>void}) {
  const describedBy = useId(), cancel = useRef<HTMLButtonElement|null>(null);
  return <Dialog open={open} onOpenChange={next=>{if (!next) onAnswer(false);}}>
    <SurfaceFrame free size="confirm" role="alertdialog" describedBy={question.description ? describedBy : undefined}
      onOpenAutoFocus={event=>{event.preventDefault();cancel.current?.focus({preventScroll:true});}}>
      <DialogTitle>{question.title}</DialogTitle>
      {question.description && <Primitive.Description id={describedBy} className="bt-surface-description">{question.description}</Primitive.Description>}
      <DialogActions>
        <Button ref={cancel} raised variant="outline" onClick={()=>onAnswer(false)}>{question.cancelLabel}</Button>
        <Button raised variant={question.destructive ? 'destructive' : 'default'} onClick={()=>onAnswer(true)}>{question.confirmLabel}</Button>
      </DialogActions>
    </SurfaceFrame>
  </Dialog>;
}
