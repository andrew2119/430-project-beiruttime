import { useEffect, useRef, useState } from 'react';

const TRIES=4;

/**
 * Asks a read again by itself while it is `failed`, a few times with growing pauses and never endlessly.
 * The tries come back once the read answers, and when `scope` changes (another request). Returns
 * `gaveUp` once the tries are spent, so the page can say so and offer Refresh.
 */
export function useReask(failed:boolean,refetch:()=>unknown,scope:string){
 const[tries,setTries]=useState(0),latest=useRef(refetch),at=useRef(scope);
 latest.current=refetch;
 useEffect(()=>{
  if(at.current!==scope){at.current=scope;setTries(0);return;}
  if(!failed){if(tries>0)setTries(0);return;}
  if(tries>=TRIES)return;
  const timer=setTimeout(()=>{setTries(count=>count+1);void latest.current();},1500*(tries+1));
  return()=>clearTimeout(timer);
 },[failed,tries,scope]);
 return{gaveUp:failed&&tries>=TRIES};
}
