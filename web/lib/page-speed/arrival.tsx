'use client';
import { useCallback, type ReactNode } from 'react';
import { usePageReadScope } from './provider';
/** One real answer arrival per view/access, not per refresh/filter/render. The
 * shared CSS owns the fade and the reduced-motion floor, the same for every input. */
export function AnswerArrival({view,children,held=false}: {view:string;children:ReactNode;held?:boolean}) {
  const scope = usePageReadScope();
  const attach = useCallback((node:HTMLDivElement|null)=>{if (node && scope.claimArrival(view, held)) node.setAttribute('data-bt-arrival','');},[scope,view,held]);
  return <div ref={attach} className="bt-arrive" data-page-answer="">{children}</div>;
}
