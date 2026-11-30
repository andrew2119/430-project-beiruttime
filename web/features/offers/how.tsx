'use client';
import { Handshake } from 'lucide-react';
import { Card, CardHead, Facts } from '@beirut-time/ui/foundation';
import { useQuoteCopy } from '@/features/pricing/quote-shared';
import { useOfferCopy } from './copy';

/** The offer terms, readable before signing in. */
export function HowOffersWork(){
 const {locale}=useQuoteCopy(),c=useOfferCopy(locale);
 return <div data-offer-terms><Card as="section" className="l14-stack">
  <CardHead icon={Handshake} title={c.howTitle} description={c.howLead}/>
  <Facts aria-label={c.howTitle} items={[
   {label:c.howOffer,value:c.howOfferValue},{label:c.howAnswer,value:c.howAnswerValue},{label:c.howCounter,value:c.howCounterValue},
   {label:c.howMinimum,value:c.howMinimumValue},{label:c.howLimit,value:c.howLimitValue},
   {label:c.howAgreed,value:c.howAgreedValue},
  ]}/>
 </Card></div>;
}
