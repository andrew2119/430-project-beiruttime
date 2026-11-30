'use client';
import { useEffect, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock } from 'lucide-react';
import { authenticatedRequest } from '@/features/identity/session';
import { Button, ButtonLink, Card, CardHead, Input, formatUsd } from '@beirut-time/ui/foundation';
import type { OfferMinimum } from '@contracts/contracts-pricing/offers';
import { editableAmount, parseMinor } from '@/features/pricing/money';
import { unconfirmedWrite } from '@/features/pricing/quote-commands';
import { QuoteFailure, QuoteLoading, fill, post, quoteBase, useQuoteCopy } from '@/features/pricing/quote-shared';
import { useOfferCopy } from './copy';
import { useStableKeys } from './shared';

type OwnListing={id:string;revision:number;status:string;is_hidden:boolean;facts:{brand:string;model:string;currency:string;price_minor:number|null;sale_mode:string}};
type Scope={scope:string;organization:string};
const query=(organization:string,first:string)=>organization?`${first}organization_id=${encodeURIComponent(organization)}`:'';
type OwnPage={items:OwnListing[];next_cursor:string|null};
const ownPage=(organization:string,before:string,signal:AbortSignal)=>authenticatedRequest<OwnPage>(`/api/web/v1/catalog/v1/seller/listings?limit=50${before&&`&before=${encodeURIComponent(before)}`}${query(organization,'&')}`,{signal});
function Editor({listing,scope,organization}:Scope&{listing:OwnListing}){
 const {locale,t}=useQuoteCopy(),c=useOfferCopy(locale),keys=useStableKeys(),cache=useQueryClient();
 const [typed,setTyped]=useState<string|null>(null),[problem,setProblem]=useState('');
 const url=`${quoteBase}/offers/minimum/${listing.id}`,key=['l14',scope,'minimum',listing.id];
 const current=useQuery({queryKey:key,queryFn:({signal})=>authenticatedRequest<OfferMinimum>(`${url}?listing_revision=${listing.revision}${query(organization,'&')}`,{signal})});
 const save=useMutation({mutationFn:(body:{listing_revision:number;minimum_minor:number|null})=>authenticatedRequest<unknown>(`${url}${query(organization,'?')}`,{...post(body,keys.stable(JSON.stringify(body))),method:'PUT'}),
  onSuccess:()=>{setTyped(null);keys.clear();void cache.invalidateQueries({queryKey:key});}});
 if(current.isPending)return <QuoteLoading/>;
 if(current.isError)return <QuoteFailure error={current.error} retry={()=>void current.refetch()}/>;
 const saved=current.data.minimum_minor,value=typed??(saved===null?'':editableAmount(saved,'USD'));
 const submit=()=>{
  if(save.isPending)return;
  let minor:number;
  try {minor=parseMinor(value,'USD');} catch {setProblem(t.requiredFields);return;}
  setProblem('');save.mutate({listing_revision:listing.revision,minimum_minor:minor});
 };
 return <form className="l14-form" noValidate onSubmit={event=>{event.preventDefault();submit();}}>
  <p className="bt-text">{saved===null?c.minUnset:fill(c.minCurrent,{price:formatUsd(saved,locale)})}</p>
  <Input name={`minimum-${listing.id}`} label={c.minAmount} hint={c.minHint} error={problem||undefined} inputMode="decimal" autoComplete="off" required readOnly={save.isPending} value={value} onValueChange={next=>{setTyped(next);setProblem('');save.reset();}}/>
  <div className="l14-actions"><Button type="submit" raised busy={save.isPending}>{c.minSave}</Button>{saved!==null&&<Button raised variant="outline" size="sm" disabled={save.isPending} onClick={()=>save.mutate({listing_revision:listing.revision,minimum_minor:null})}>{c.minRemove}</Button>}</div>
  {save.isSuccess&&<p className="bt-text" role="status">{save.variables.minimum_minor===null?c.minRemoved:c.minSaved}</p>}
  <QuoteFailure write error={save.error} retry={unconfirmedWrite(save.error)?()=>save.mutate(save.variables!):undefined}/>
 </form>;
}
function Row({listing,scope,organization}:Scope&{listing:OwnListing}){
 const {locale,t}=useQuoteCopy(),c=useOfferCopy(locale),[open,setOpen]=useState(false);
 const price=listing.facts.price_minor;
 return <li className="l14-stack" data-minimum-listing={listing.id}>
  <div className="l14-row">
   <p className="bt-text">{listing.facts.brand} · {listing.facts.model}{price!=null&&<> · <bdi>{fill(t.askingPrice,{price:formatUsd(price,locale)})}</bdi></>}</p>
   <Button raised variant="outline" size="sm" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?c.minClose:c.minEdit}</Button>
  </div>
  {open&&<Editor listing={listing} scope={scope} organization={organization}/>}
 </li>;
}
/** The seller's way in: their own published watches that take offers, each with its private minimum. */
export function PrivateMinimums({scope,organization}:Scope){
 const {locale}=useQuoteCopy(),c=useOfferCopy(locale),[open,setOpen]=useState(false);
 // Every page of the seller's listings: a watch that takes offers may be older than the newest fifty.
 const listings=useInfiniteQuery({queryKey:['l14',scope,'own-listings'],enabled:open,initialPageParam:'',
  queryFn:({pageParam,signal}:{pageParam:string;signal:AbortSignal})=>ownPage(organization,pageParam,signal),getNextPageParam:last=>last.next_cursor||undefined});
 const {hasNextPage,isFetching,isError,fetchNextPage}=listings;
 // Each page is shown as it arrives and the next one follows; a failed page waits for Try again.
 useEffect(()=>{if(open&&hasNextPage&&!isFetching&&!isError)void fetchNextPage();},[open,hasNextPage,isFetching,isError,fetchNextPage]);
 const items=(listings.data?.pages.flatMap(page=>page.items)??[]).filter(item=>item.status==='published'&&!item.is_hidden&&item.facts.currency==='USD'&&['fixed_price','offer'].includes(item.facts.sale_mode));
 return <Card as="section" className="l14-stack">
  <CardHead icon={Lock} title={c.minTitle} description={c.minLead} actions={<Button raised variant="outline" size="sm" aria-expanded={open} onClick={()=>setOpen(!open)}>{open?c.minClose:c.minOpen}</Button>}/>
  {open&&(listings.isPending?<QuoteLoading/>:<>
   {items.length>0&&<ul className="l14-stack l14-minimums">{items.map(item=><Row key={item.id} listing={item} scope={scope} organization={organization}/>)}</ul>}
   {isError?<QuoteFailure error={listings.error} retry={()=>void(listings.isFetchNextPageError?fetchNextPage():listings.refetch())}/>
    :hasNextPage?<QuoteLoading/>
    :items.length===0&&<><p className="bt-text">{c.minNone}</p><div className="l14-actions"><ButtonLink raised variant="outline" size="sm" href={`/${locale}/seller/listings${query(organization,'?')}`}>{c.minListings}</ButtonLink></div></>}
  </>)}
 </Card>;
}
