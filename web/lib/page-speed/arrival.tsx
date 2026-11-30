'use client';
import { useCallback, type ReactNode } from 'react';
import { usePageReadScope } from './provider';
import { isHistoryReturn } from './history-scroll';
/** One real answer arrival per view/access, not per refresh/filter/render. The
 * shared CSS owns the fade and the keyboard/reduced-motion floor. */
export function AnswerArrival({view,children,held=false}: {view:string;children:ReactNode;held?:boolean}) {
  const scope = usePageReadScope();
  const attach = useCallback((node:HTMLDivElement|null)=>{if (node && scope.claimArrival(view, held || isHistoryReturn())) node.setAttribute('data-bt-arrival','');},[scope,view,held]);
  return <div ref={attach} className="bt-arrive" data-page-answer="" data-bt-motion-input={scope.input}>{children}</div>;
}
