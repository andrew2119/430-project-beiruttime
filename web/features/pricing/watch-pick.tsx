'use client';
import { useRef, useState, type FormEvent } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Fold, Input, Radio, State, formatAmount } from '@beirut-time/ui/foundation';
import type { WatchSummary } from '@contracts/contracts-catalog/discovery';
import { discoveryApi } from '@/features/discovery/api';
import { ApiError } from '@/lib/api/client';
import { boundedValue, defaults } from '@/features/discovery/url-state';
import { Failure, Loading, useCopy } from './shared';

const key=['l07','public','pick-watches'];
/** The same listing, as far as a preview of it goes: a new revision, sale state or price can be picked again. */
const unchanged=(a:WatchSummary,b:WatchSummary)=>a.id===b.id&&a.revision===b.revision&&a.sale_mode===b.sale_mode&&a.sale_state===b.sale_state&&a.price?.amount===b.price?.amount&&a.price?.currency===b.price?.currency;
/** The search could not fill a page within its limit: only a narrower search helps. */
const wide=(error:unknown)=>error instanceof ApiError&&error.code==='search_window_unavailable';
/** What a failed read of the list offers; a search that was too wide has no retry. */
function Trouble({error,retry}:{error:unknown;retry:()=>void}) {
  const {t}=useCopy();
  return wide(error)?<State title={t.narrowSearch} body={t.narrowSearchBody} headingLevel={3}/>:<Failure error={error} retry={retry}/>;
}
/** A published watch picked by name and price, so nobody types its reference.
 * The published list is read only while the picker is open. */
export function WatchPick({value,onPick}:{value:WatchSummary|null;onPick:(watch:WatchSummary)=>void}) {
  const {locale,t}=useCopy(),client=useQueryClient();
  const [open,setOpen]=useState(false),[typed,setTyped]=useState(''),[words,setWords]=useState('');
  const box=useRef<HTMLDivElement>(null),reading=useRef<string|null>(null);
  const list=useInfiniteQuery({queryKey:[...key,words],enabled:query=>open&&!(query.state.data===undefined&&wide(query.state.error)),staleTime:Infinity,gcTime:0,refetchOnReconnect:false,refetchOnWindowFocus:false,initialPageParam:'',
    queryFn:({pageParam,signal}:{pageParam:string;signal:AbortSignal})=>discoveryApi.search({...defaults,q:words,cursor:pageParam},signal),
    getNextPageParam:last=>last.next_cursor??undefined});
  // No retry is offered for a search that was too wide.
  const tooWide=wide(list.error);
  const label=(watch:WatchSummary)=>`${watch.title} · ${watch.price?formatAmount(watch.price.amount,locale,watch.price.currency,t.noPrice):t.noPrice}`;
  // Each opening and each new search reads the list again, so a price that changed since is shown as it is now.
  // Closing also cancels a read still waiting, say for the connection, so none runs while the list is shut.
  // A search refused as too wide, with nothing to show, keeps its refusal: reopening sends nothing.
  const toggle=(next:boolean)=>{if(!next)void client.cancelQueries({queryKey:key});else if(!(tooWide&&!list.data))void client.resetQueries({queryKey:key});setOpen(next);};
  // The same words again cannot answer a search that was too wide, so they send nothing.
  const search=(event:FormEvent)=>{event.preventDefault();const next=typed.trim();if(next!==words)setWords(next);else if(!tooWide)void client.resetQueries({queryKey:[...key,words]});};
  // Closing hands focus back to the button that opens the list.
  const close=()=>{box.current?.querySelector<HTMLElement>('[aria-expanded]')?.focus();toggle(false);};
  // A next page that is too old to follow reads the list again from its start.
  // The first press owns that read and what follows it; another press while it is out does nothing.
  const more=async()=>{
    if(reading.current===words)return;
    reading.current=words;
    try {
      const {error}=await list.fetchNextPage({cancelRefetch:false});
      if(error instanceof ApiError&&error.code==='invalid_cursor')void client.resetQueries({queryKey:[...key,words]});
    } finally {if(reading.current===words)reading.current=null;}
  };
  const items=list.data?.pages.flatMap(page=>page.items)??[];
  return <div className="l14-stack" ref={box}>
    {value&&<p className="bt-text" role="status">{t.chosenWatch}: <bdi>{label(value)}</bdi></p>}
    <Fold label={value?t.changeWatch:t.chooseWatch} open={open} onOpenChange={toggle}>
      <div className="l14-stack">
        <form className="l14-form" noValidate onSubmit={search}>
          <Input name="watch_search" type="search" label={t.searchWatches} autoComplete="off" value={typed} onValueChange={next=>setTyped(boundedValue('q',next))}/>
          <div className="l14-actions"><Button raised variant="outline" type="submit">{t.search}</Button></div>
        </form>
        {/* A shut list draws no loading bars: a hidden bar still counts as a page that has not come to rest. */}
        {list.isPending?open&&<Loading/>:items.length===0&&list.error?<Trouble error={list.error} retry={()=>void list.refetch()}/>:items.length===0?<State title={t.noWatches} body={t.noWatchesBody} headingLevel={3}/>:<fieldset className="l14-scope">
          <legend className="bt-sr-only">{t.chooseWatch}</legend>
          {/* An entry counts as picked only while it is as it was picked; a changed listing can be picked again.
              Arrow keys move the choice through the list, so choosing never closes it. */}
          {items.map(watch=><Radio key={watch.id} name="quote-watch" value={watch.id} label={label(watch)} checked={!!value&&unchanged(value,watch)} onCheckedChange={checked=>{if(checked)onPick(watch);}}/>)}
          {list.error&&<Trouble error={list.error} retry={()=>void more()}/>}
          {list.hasNextPage&&!list.error&&<div className="l14-actions"><Button raised variant="outline" busy={list.isFetchingNextPage} onClick={()=>void more()}>{t.showMore}</Button></div>}
        </fieldset>}
        {value&&<div className="l14-actions"><Button raised variant="outline" onClick={close}>{t.useWatch}</Button></div>}
      </div>
    </Fold>
  </div>;
}
