'use client';
import { useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { useQueries } from '@tanstack/react-query';
import { Badge, Button, Card, Dialog, DialogContent, ScrollRegion, formatNumber } from '@beirut-time/ui/foundation';
import type { WatchDetail } from '@contracts/contracts-catalog/discovery';
import { useLocale } from '@/shell/locale-context';
import { BusinessNote } from '@/shell/business-name';
import { discoveryApi } from './api';
import { fill, saleStateLabel, sellerLine } from './url-state';
import en from './en.json';
import ar from './ar.json';

export function toggleComparison(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter(value=>value!==id) : ids.length<3 ? [...ids,id] : ids;
}

type Copy = typeof en;
const rows:{label:(t:Copy)=>string; value:(watch:WatchDetail,t:Copy,locale:'en'|'ar')=>ReactNode}[] = [
  {label:t=>t.year, value:(watch,t,locale)=>watch.year!=null?formatNumber(watch.year,locale,{useGrouping:false}):t.notStated},
  {label:t=>t.reference, value:(watch,t)=>watch.reference||t.notStated},
  {label:t=>t.condition, value:(watch,t)=>watch.condition||t.notStated},
  {label:t=>t.documents, value:(watch,t)=>watch.no_documents===true?t.noDocuments:watch.no_documents===false?t.papers:t.documentsUnknown},
  {label:t=>t.sellerRow, value:(watch,t)=><>{sellerLine(watch.seller,t)}{watch.seller.kind!=='private'&&<BusinessNote name={watch.seller.display_name}/>}</>},
];

/** The tray of chosen watches, and the side-by-side table it opens. */
export function Comparison({ids,remove,clear}:{ids:string[];remove:(id:string)=>void;clear:()=>void}) {
  const locale=useLocale(),t=locale==='ar'?ar:en;
  const [open,setOpen]=useState(false);
  const compareButton=useRef<HTMLButtonElement>(null),clearButton=useRef<HTMLButtonElement>(null);
  const chosen=ids.slice(0,3);
  const queries=useQueries({queries:chosen.map(id=>({queryKey:['discovery','public','watch',id],queryFn:({signal}:{signal:AbortSignal})=>discoveryApi.detail(id,signal),retry:false,staleTime:0,refetchInterval:open?15000:false as const}))});
  if(!chosen.length)return null;
  const count=formatNumber(chosen.length,locale);
  // A chosen watch that sold, was reserved or left the collection is named, never left blank.
  const shown=queries.map(query=>query.isError?undefined:query.data);
  const gone=queries.filter((query,index)=>{const watch=shown[index];return query.isError||(watch!=null&&watch.sale_state!=='available');}).length;
  return <section className="discovery-compare-dock" aria-label={t.compare}><Card className="discovery-compare-tray">
    <p role="status">{fill(t.compareCount,{count})}{gone>0&&<> <Badge tone="warning">{fill(t.compareGoneCount,{count:formatNumber(gone,locale)})}</Badge></>}</p>
    <div className="discovery-compare-actions">
      <Button ref={compareButton} aria-haspopup="dialog" aria-expanded={open} disabled={chosen.length<2} onClick={()=>setOpen(true)}>{t.compareOpen}</Button>
      <Button ref={clearButton} variant="ghost" size="sm" onClick={clear}>{t.compareClear}</Button>
    </div></Card>
    <Dialog open={open} onOpenChange={setOpen}><DialogContent size="wide" title={t.compareTable} description={t.compareHelp} closeLabel={t.closeCompare} onCloseAutoFocus={event=>{
      // Removing down to one watch disables Compare, which cannot take focus.
      event.preventDefault();(compareButton.current?.disabled?clearButton.current:compareButton.current)?.focus({preventScroll:true});}}>
      <ScrollRegion axis="horizontal" label={t.compareTable}>
        <table className="discovery-compare-table">
          <thead><tr><th scope="col">{t.compareWatch}</th>{queries.map((query,index)=>{const watch=shown[index];return <th scope="col" key={chosen[index]}>
            {watch?<><Link className="discovery-text-link" href={`/${locale}/watches/${encodeURIComponent(watch.id)}`}>{watch.title}</Link>{watch.sale_state!=='available'&&<Badge tone="warning">{saleStateLabel(watch.sale_state,t)}</Badge>}{watch.demo&&<Badge tone="warning">{t.demo}</Badge>}</>:query.isPending?t.loading:t.listingUnavailable}
          </th>;})}</tr></thead>
          <tbody>{rows.map((row,rowIndex)=><tr key={row.label(t)}><th scope="row">{row.label(t)}</th>{queries.map((query,index)=>{
            const watch=shown[index];
            if(watch?.sale_state==='available')return <td key={chosen[index]}>{row.value(watch,t,locale)}</td>;
            if(query.isPending)return <td key={chosen[index]}><span className="sr-only">{t.loading}</span></td>;
            // One note spans the column: the facts of a watch no longer for sale are not compared.
            return rowIndex===0?<td key={chosen[index]} rowSpan={rows.length} className="discovery-compare-gone"><p className="notice">{t.compareGone}</p></td>:null;
          })}</tr>)}</tbody>
          <tfoot><tr><td/>{chosen.map(id=><td key={id}><Button variant="outline" size="sm" onClick={()=>{remove(id);if(chosen.length<=2)setOpen(false);}}>{t.removeComparison}</Button></td>)}</tr></tfoot>
        </table>
      </ScrollRegion>
    </DialogContent></Dialog>
  </section>;
}
