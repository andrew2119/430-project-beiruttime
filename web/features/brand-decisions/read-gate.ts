/**
 * Lets only a few reads of one kind run at once, the rest wait their turn in arrival order.
 * The gateway to a service runs 16 calls at once and turns a call away after 1 s of waiting, so a
 * page that draws a card per request must not start every card's read in the same moment.
 * A read that is cancelled while it waits leaves the line without ever starting.
 */
export function readGate(limit:number){
 let active=0;const waiting:(()=>void)[]=[];
 const next=()=>{const start=waiting.shift();if(start)start();else active--;};
 return async function gated<T>(run:()=>Promise<T>,signal?:AbortSignal):Promise<T>{
  if(signal?.aborted)throw signal.reason??new DOMException('Aborted','AbortError');
  if(active<limit)active++;
  else await new Promise<void>((resolve,reject)=>{
   const start=()=>{signal?.removeEventListener('abort',cancel);resolve();};
   const cancel=()=>{const at=waiting.indexOf(start);if(at>=0)waiting.splice(at,1);reject(signal!.reason??new DOMException('Aborted','AbortError'));};
   waiting.push(start);signal?.addEventListener('abort',cancel,{once:true});
  });
  try{return await run();}finally{next();}
 };
}

/** Every card asks for its people list when the page opens; at most this many of those asks run at once (each takes seconds). */
export const ASSIGNMENT_READS_AT_ONCE=6;
export const assignmentGate=readGate(ASSIGNMENT_READS_AT_ONCE);

/** The same holds for each card's decision read and its decision-readiness read (the heavier one), each in a line of its own. */
export const DECISION_READS_AT_ONCE=6;
export const READINESS_READS_AT_ONCE=3;
export const decisionGate=readGate(DECISION_READS_AT_ONCE);
export const readinessGate=readGate(READINESS_READS_AT_ONCE);
