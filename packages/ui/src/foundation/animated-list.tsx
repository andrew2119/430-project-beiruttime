'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { cn } from '../utils';
import { prefersReducedMotion } from '../motion-tokens';
import { finishListExit, initialList, updateList, type ListKey, type RowPhase } from './list-model';
import { createRowBatch } from './row-motion';
type Batch = ReturnType<typeof createRowBatch>;
/** `semantics="list"` names the box a list and each row an item; `"none"`
 * leaves both unnamed for a caller that owns its own roles (a toolbar of
 * chips, a group); naming the box with `role` also leaves the rows unnamed, so a caller that
 * passes `role="list"` names its own items. `flow` lays rows out as grid cells or inline chips. */
type Props<T> = {items:readonly T[]; getKey:(item:T)=>ListKey; children:(item:T,index:number)=>ReactNode; enters?:(item:T,shownBefore:boolean)=>boolean; empty?:ReactNode; grid?:boolean; flow?:'grid'|'inline'; className?:string; input?:'pointer'|'keyboard'|'none';
  as?:'div'|'section'; semantics?:'list'|'none'; role?:'list'|'group'|'region'|'feed'; id?:string; 'aria-label'?:string; 'aria-labelledby'?:string};

function Row({itemKey,phase,children,nodesRef,batchRef,listed}: {itemKey:ListKey; phase:RowPhase; children:ReactNode; nodesRef:RefObject<Map<ListKey,HTMLElement>>; batchRef:RefObject<Batch>; listed:boolean}) {
  const attach = useCallback((node:HTMLDivElement|null)=>{
    if (!node) return;
    nodesRef.current.set(itemKey,node);
    return ()=>{if (nodesRef.current.get(itemKey) === node) {nodesRef.current.delete(itemKey);batchRef.current.remove(itemKey);}};
  },[itemKey,nodesRef,batchRef]);
  return <div ref={attach} role={listed ? 'listitem' : undefined} className="bt-row-motion" inert={phase === 'exit' ? true : undefined} aria-hidden={phase === 'exit' ? true : undefined}>{children}</div>;
}
function ListCore<T>({items,getKey,children,enters,empty,grid = false,flow,className,input = 'none',as = 'div',semantics = 'list',role,id,'aria-label':label,'aria-labelledby':labelledBy}:Props<T>) {
  const [snapshot,setSnapshot] = useState(()=>initialList(items,getKey));
  const immediate = input === 'keyboard' || prefersReducedMotion();
  if (snapshot.source !== items) setSnapshot(updateList(snapshot,items,getKey,enters,!immediate));
  const rootRef = useRef<HTMLElement|null>(null), nodesRef = useRef(new Map<ListKey,HTMLElement>()), batchRef = useRef(createRowBatch());
  const finish = useCallback((key:ListKey)=>setSnapshot(current=>finishListExit(current,key)),[]);
  const attachRoot = useCallback((node:HTMLElement|null)=>{rootRef.current = node;},[]);
  useLayoutEffect(()=>{
    if (rootRef.current) batchRef.current.update(rootRef.current,nodesRef.current,snapshot.order,snapshot.phases,snapshot.atomic || immediate,finish);
  },[snapshot,immediate,finish,children,grid,flow,className]);
  useEffect(()=>{
    const root = rootRef.current, batch = batchRef.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(()=>batch.measure(root,nodesRef.current));observer.observe(root);
    return ()=>observer.disconnect();
  },[]);
  useEffect(()=>{const batch = batchRef.current;return ()=>batch.dispose();},[]);
  const Box = as, listed = semantics === 'list' && role === undefined;
  return <Box ref={attachRoot} id={id} role={role ?? (listed && snapshot.order.length ? 'list' : undefined)} aria-label={label} aria-labelledby={labelledBy} className={cn('bt-live-list',grid && 'bt-row-grid',className)} data-flow={flow ?? (grid ? 'grid' : undefined)} data-bt-motion-input={input}>
    {snapshot.order.length ? snapshot.order.map((key,index)=><Row key={key} itemKey={key} phase={snapshot.phases.get(key) ?? 'steady'} nodesRef={nodesRef} batchRef={batchRef} listed={listed}>{children(snapshot.items.get(key) as T,index)}</Row>) : empty}
  </Box>;
}
/** Scope changes clear retained rows in the same commit, never through an exit
 * hold. A signed-in caller uses its access partition as the required scope. */
export function AnimatedList<T>({scopeKey,items,getKey,children,enters,empty,grid,flow,className,input,as,semantics,role,id,'aria-label':label,'aria-labelledby':labelledBy}:Props<T> & {scopeKey:string}) {
  return <ListCore key={scopeKey} items={items} getKey={getKey} enters={enters} empty={empty} grid={grid} flow={flow} className={className} input={input} as={as} semantics={semantics} role={role} id={id} aria-label={label} aria-labelledby={labelledBy}>{children}</ListCore>;
}
