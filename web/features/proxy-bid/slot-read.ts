'use client';
import {useCallback,useEffect,useState} from 'react';
import type {AuctionSnapshot} from '@contracts/contracts-auction/core';
import {request} from '@/lib/api/client';

type Answer={items:AuctionSnapshot[]};
/** Public slot read while its host has no shared page scope. */
export function useSlotAuction(listingId:string|undefined) {
  const [answer,setAnswer]=useState<{data:Answer|undefined;isPending:boolean;isError:boolean;isSuccess:boolean}>({data:undefined,isPending:true,isError:false,isSuccess:false});
  const [attempt,setAttempt]=useState(0);
  const refetch=useCallback(()=>setAttempt(value=>value+1),[]);
  useEffect(()=>{
    if(!listingId) return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    async function read() {
      const deadline=setTimeout(()=>controller.abort(),600);
      try {
        const data=await request<Answer>(`/api/web/v1/auction/v1/auctions?listing_id=${encodeURIComponent(listingId!)}`,{signal:controller.signal});
        if(!controller.signal.aborted) setAnswer({data,isPending:false,isError:false,isSuccess:true});
      } catch {
        if(!disposed) setAnswer(previous=>({...previous,isPending:false,isError:true,isSuccess:false}));
      } finally {
        clearTimeout(deadline);
        if(!disposed) timer=setTimeout(refetch,1000);
      }
    }
    let disposed=false;
    void read();
    return ()=>{disposed=true;controller.abort();clearTimeout(timer);};
  },[listingId,attempt,refetch]);
  return {...answer,refetch};
}
