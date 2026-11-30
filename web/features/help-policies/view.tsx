'use client';

import { useState } from 'react';
import { BadgeCheck, Building2, CreditCard, FileText, Gavel, LifeBuoy, Percent, RotateCcw, ShieldAlert, ShieldCheck, ShoppingBag, Tag, Wrench, BookOpen, ReceiptText, type LucideIcon } from 'lucide-react';
import { Button, ButtonLink, Card, CardHead, Input, Segmented, State, formatNumber, formatDate } from '@beirut-time/ui/foundation';
import { PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { copy } from './copy';
import { helpMatches, policyGuidance } from './model';
import './styles.css';

// The guidance revision starts with the date it was last updated, for example 2026-11-29.1.
// Each section is reachable from other pages at /<locale>/help#help-<id>; the precise
// rules kept beside a section for operators are never shown here.
const updated = policyGuidance.revision.slice(0,10);
const commercialSections = new Set(['fees','jobs','payments','failed-inspection','returns','warranty']);
const sectionIcons:Record<string,LucideIcon> = {buyer:ShoppingBag, seller:Tag, business:Building2, fees:Percent, jobs:Wrench, payments:CreditCard, auction:Gavel, authentication:ShieldCheck, 'failed-inspection':ShieldAlert, returns:RotateCcw, warranty:BadgeCheck, support:LifeBuoy, terms:FileText};
/** One rule per line; a worked example sits in its own note box. */
function HelpBody({body, example}:{body:string; example:string}) {
  const blocks:{note:boolean; lines:string[]}[] = [];
  for (const line of body.split('\n')) {
    const note = line.startsWith(example), last = blocks[blocks.length-1];
    if (!note && last && !last.note) last.lines.push(line); else blocks.push({note, lines:[line]});
  }
  return <div className="l20-help-copy">{blocks.map(block=>block.note
    ? <p key={block.lines[0]} className="bt-text l20-help-example">{block.lines[0]}</p>
    : <ul key={block.lines[0]} className="l20-help-rules">{block.lines.map(line=><li key={line} className="bt-text">{line}</li>)}</ul>)}</div>;
}
export default function HelpPolicies() {
  const locale = useLocale(), t = copy[locale];
  const [query,setQuery] = useState(''), [section,setSection] = useState('all');
  const articles = helpMatches(query).filter(article=>section === 'all' || commercialSections.has(article.id));
  return <PageFrame>
    <PageHeader title={t.title} count={t.intro}
      tools={<div role="search" aria-label={t.search} className="l20-help-search"><Input className="l20-help-field" label={t.search} id="help-search" enterKeyHint="search" placeholder={t.searchHint} value={query} onValueChange={value=>setQuery(value.slice(0,200))}/>
        {query !== '' && <Button raised variant="outline" onClick={()=>setQuery('')}>{t.clear}</Button>}</div>}
      tabs={<Segmented label={t.mode} value={section} onValueChange={setSection} locale={locale} options={[{value:'all',label:t.all,icon:<BookOpen/>},{value:'commercial',label:t.commercial,icon:<ReceiptText/>}]}/>}/>
    <PageBody>
      <div className="l20-help-meta">
        <p className="bt-text">{t.version}: <time dateTime={updated}>{formatDate(updated,locale)}</time></p>
        <p className="bt-text" role="status">{t.result}: <span className="bt-number">{formatNumber(articles.length,locale)}</span></p>
      </div>
      {articles.length === 0 && <State title={t.empty} body={t.emptyBody}/>}
      <div className="l20-help-articles">{articles.map(article=><Card key={article.id} as="article" aria-labelledby={`help-${article.id}`}><CardHead id={`help-${article.id}`} icon={sectionIcons[article.id]} title={article[locale].title}/><HelpBody body={article[locale].body} example={t.example}/></Card>)}</div>
      <div className="l20-help-notes">
      <section aria-label={t.support}><State title={t.unavailable} body={t.contact}><ButtonLink raised href={`/${locale}/account?next=%2Fhelp`}>{t.recovery}</ButtonLink></State></section>
      <section aria-label={t.terms}><State title={t.terms} body={t.termsBody}/></section>
      </div>
    </PageBody>
  </PageFrame>;
}
