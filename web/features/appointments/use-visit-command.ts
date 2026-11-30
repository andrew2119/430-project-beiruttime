'use client';
import { useEffect, useRef, useState } from 'react';
import type { Command, Visit } from '@contracts/contracts-service/appointments';
import { ApiError } from '@/lib/api/client';
import { sendVisit } from './api';
import { VisitCommand } from './command';

export type SendState =
  | {step:'idle'} | {step:'sending'} | {step:'unsure'}
  | {step:'refused';code:string;command:Command;choices:string[]};

const LATER = new Set([408,425,429]);

/** Sends one change at a time. An unanswered change stays locked until the same one is answered. */
export function useVisitCommand(fingerprint:string,onSaved:(visit:Visit)=>void,onRefused:()=>void) {
  const [machine] = useState(()=>new VisitCommand());
  const [state,setState] = useState<SendState>({step:'idle'});
  const active = useRef<AbortController|null>(null);
  useEffect(()=>{
    const clear = ()=>{active.current?.abort();active.current = null;machine.clear();setState({step:'idle'});};
    window.addEventListener('bt:access-change',clear);
    return ()=>{active.current?.abort();window.removeEventListener('bt:access-change',clear);};
  },[machine]);
  async function send(command:Command) {
    if (active.current) return;
    const pending = machine.begin(command), controller = new AbortController();
    active.current = controller;setState({step:'sending'});
    try {
      const visit = await sendVisit(pending,fingerprint,controller.signal);
      if (controller.signal.aborted) return;
      machine.acknowledge(visit);setState({step:'idle'});onSaved(visit);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof ApiError && error.status < 500 && !LATER.has(error.status)) {
        machine.reject();
        const candidates = error.details.candidates;
        setState({step:'refused',code:error.code,command:pending,
          choices:Array.isArray(candidates) ? candidates.filter((item):item is string=>typeof item === 'string') : []});
        onRefused();
      } else setState({step:'unsure'});
    } finally {
      if (active.current === controller) active.current = null;
    }
  }
  return {
    state,send,
    retry:()=>{if (machine.pending) void send(machine.pending);},
    reset:()=>{if (!machine.pending) setState({step:'idle'});},
    locked:state.step === 'sending' || state.step === 'unsure',
  };
}
