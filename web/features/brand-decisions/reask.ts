import { useEffect, useState } from 'react';

const TRIES=4;

/**
 * Asks a read again by itself while it is `failed`, a few times with growing pauses and never endlessly.
 * The tries come back only once the read really answered (not failed and not being asked), never while
 * an ask is under way, and when `scope` changes (another request). Returns
 * `gaveUp` once the tries are spent, so the page can say so and offer Refresh.
 */
export function useReask(failed:boolean,fetching:boolean,refetch:()=>unknown,scope:string){
 const[state,setState]=useState({scope,tries:0});
 // The tries are given back during render (the supported way to reset state from props), not in an effect.
 if(state.scope!==scope||(!failed&&!fetching&&state.tries>0))setState({scope,tries:0});
 const tries=state.scope===scope?state.tries:0;
 useEffect(()=>{
  if(!failed||fetching||tries>=TRIES)return;
  const timer=setTimeout(()=>{setState({scope,tries:tries+1});void refetch();},1500*(tries+1));
  return()=>clearTimeout(timer);
 },[failed,fetching,tries,scope,refetch]);
 return{gaveUp:failed&&tries>=TRIES};
}
