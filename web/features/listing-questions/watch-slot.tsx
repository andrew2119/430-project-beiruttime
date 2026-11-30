'use client';
import { ButtonLink } from '@beirut-time/ui/foundation';
import type { SlotContext } from '@/registry-types';
import { copy } from './copy';

/** Everyone on a watch page, signed in or not, can open that watch's questions. */
export default function WatchAsk({resourceId,locale}:SlotContext){
 if(!resourceId)return null;
 const c=copy[locale==='ar'?'ar':'en'];
 return <div className="discovery-offer-slot" data-watch-ask>
  <p className="discovery-help">{c.askNote}</p>
  <ButtonLink raised variant="outline" size="sm" href={`/${locale}/questions?listing=${encodeURIComponent(resourceId)}`}>{c.ask}</ButtonLink>
 </div>;
}
