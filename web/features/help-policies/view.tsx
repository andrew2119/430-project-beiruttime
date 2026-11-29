'use client';

import { useState } from 'react';
import { Search } from 'lucide-react';
import { Button, ButtonLink, Card, State, formatNumber } from '@beirut-time/ui/foundation';
import { HeaderTabs, PageBody, PageFrame, PageHeader } from '@/shell/foundation/page';
import { useLocale } from '@/shell/locale-context';
import { copy } from './copy';
import { helpMatches, policyGuidance } from './model';
import './styles.css';

// The guidance revision starts with the date it was last updated, for example 2026-11-29.1.
// Each section is reachable from other pages at /<locale>/help#help-<id>; the precise
// rules kept beside a section for operators are never shown here.
const updated = policyGuidance.revision.slice(0,10);
const commercialSections = new Set(['fees','jobs','payments','failed-inspection','returns','warranty']);
export default function HelpPolicies() {
  const locale = useLocale(), t = copy[locale];
  const [query,setQuery] = useState(''), [section,setSection] = useState('all');
  const articles = helpMatches(query).filter(article=>section === 'all' || commercialSections.has(article.id));
  return <PageFrame>
    <PageHeader title={t.title} count={t.intro}
      tools={<><label className="hx-search"><Search className="pg-search-icon" aria-hidden="true"/><span className="sr-only">{t.search}</span><input id="help-search" type="search" className="pg-search-field" placeholder={t.searchHint} value={query} onChange={event=>setQuery(event.currentTarget.value.slice(0,200))}/></label>
        {query !== '' && <Button variant="outline" size="sm" onClick={()=>setQuery('')}>{t.clear}</Button>}</>}
      tabs={<HeaderTabs label={t.mode} value={section} onChange={setSection} items={[{id:'all',label:t.all},{id:'commercial',label:t.commercial}]}/>}/>
    <PageBody>
      <p className="bt-text">{t.version}: <time dateTime={updated}>{new Intl.DateTimeFormat(locale,{dateStyle:'long',timeZone:'UTC'}).format(new Date(updated))}</time></p>
      <p className="bt-text" role="status">{t.result}: <span className="bt-number">{formatNumber(articles.length,locale)}</span></p>
      {articles.length === 0 && <State title={t.empty} body={t.emptyBody}/>}
      <div className="l20-help-articles">{articles.map(article=><Card key={article.id}><article aria-labelledby={`help-${article.id}`}><h2 id={`help-${article.id}`} className="bt-heading">{article[locale].title}</h2><p className="bt-text l20-help-copy">{article[locale].body}</p></article></Card>)}</div>
      <section aria-label={t.support}><State title={t.unavailable} body={t.contact}><ButtonLink href={`/${locale}/account?next=%2Fhelp`}>{t.recovery}</ButtonLink></State></section>
      <section aria-label={t.terms}><State title={t.terms} body={t.termsBody}/></section>
    </PageBody>
  </PageFrame>;
}
