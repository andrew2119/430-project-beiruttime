'use client';
import { useState } from 'react';
import { History, ReceiptText } from 'lucide-react';
import { AnimatedList, BidiReference, Button, Card, CardHead, Input, LoadingRows, Notice, SectionState, Select } from '@beirut-time/ui';
import type { Quote } from '@contracts/contracts-pricing/quotes';
import sample from '@contracts/contracts-pricing/quotes/fixtures/sample-quote.v1.json';
import { Desk, useCopy } from '@/features/pricing/shared';
import { QuoteFees } from '@/features/pricing/quotes';
import { money } from '@/features/pricing/money';

const quote = sample as Quote;
const history:Quote[] = [quote, {...quote, id:'00000000-0000-4000-8000-000000000008', payable_minor:1236000}, {...quote, id:'00000000-0000-4000-8000-000000000009', payable_minor:98500}];

/** The signed-in Exact prices page, drawn from the contract sample quote. */
export function PricesProof({state}:{state:'filled'|'empty'|'loading'}) {
  const {locale, t} = useCopy();
  const [source, setSource] = useState('sample'), [purpose, setPurpose] = useState('purchase'), [currency, setCurrency] = useState('USD');
  const items = state === 'filled' ? history : [];
  return <Desk title={t.pricesTitle} intro={t.pricesIntro} current="prices"><Notice>{t.sampleInfo}</Notice><div className="l07-grid">
    <Card className="l07-stack"><CardHead title={t.createQuote} icon={ReceiptText}/><form className="l07-form" onSubmit={event => event.preventDefault()}>
      <label>{t.source}<Select aria-label={t.source} value={source} onValueChange={setSource} options={[{value:'sample',label:t.sampleSource},{value:'listing',label:t.listingSource}]}/></label>
      <label>{t.subject}<Input name="subject" maxLength={36} required defaultValue="" dir="ltr" autoComplete="off"/></label>
      <div className="l07-pair"><label>{t.subjectRevision}<Input name="subject_revision" maxLength={9} required inputMode="numeric" defaultValue="1"/></label><label>{t.purpose}<Select aria-label={t.purpose} value={purpose} onValueChange={setPurpose} options={(['purchase','offer','bid'] as const).map(p => ({value:p, label:t[p]}))}/></label></div>
      <div className="l07-pair"><label>{t.price}<Input name="price" maxLength={20} required inputMode="decimal" defaultValue="5000.00" dir="ltr"/></label><label>{t.currency}<Select aria-label={t.currency} value={currency} onValueChange={setCurrency} options={[{value:'USD',label:'USD'}]}/></label></div>
      <Button chonk size="sm" type="submit">{t.createQuote}</Button></form><p className="l07-muted">{t.notBinding}</p></Card>
    <Card className="l07-stack"><CardHead title={t.viewQuote} icon={ReceiptText}/>{state === 'filled' ? <><QuoteFees quote={quote}/><p className="l07-muted">{t.notBinding}</p><Button chonk size="sm">{t.reviewQuote}</Button></> : state === 'loading' ? <LoadingRows label={t.loading}/> : <SectionState title={t.quoteMissing} icon={ReceiptText}/>}</Card>
  </div><section className="l07-stack"><CardHead title={t.history} icon={History}/>
    {state === 'filled' && <p role="status">{t.quoteCount}: {new Intl.NumberFormat(locale).format(3)} · {t.page} {new Intl.NumberFormat(locale).format(1)}</p>}
    {state === 'loading' && <LoadingRows label={t.loading}/>}
    <AnimatedList className="l07-history" items={items} getKey={item => item.id} empty={state === 'empty' ? <Card><SectionState title={t.emptyQuotes} icon={ReceiptText}/></Card> : undefined}>{item => <Card className="l07-actions"><Button chonk size="sm" variant="outline">{t.viewQuote} · <BidiReference>{money(item.payable_minor, item.currency, locale)}</BidiReference></Button><small>{t.sample}</small><span className="l07-reference"><BidiReference>{item.id}</BidiReference></span></Card>}</AnimatedList>
    <div className="l07-actions"><Button variant="outline" disabled>{t.previous}</Button><Button variant="outline" disabled>{t.next}</Button></div>
  </section></Desk>;
}
