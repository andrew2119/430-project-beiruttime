'use client';

import { useId, useState } from 'react';
import { Watch } from 'lucide-react';
import { Avatar, Badge, Button, ButtonLink, Card, Checkbox, Fold, ImageFrame, Input, Label, Radio, RowSkeleton, ScrollRegion, Segmented, Select, Skeleton, State, Switch, Textarea, WatchImage, formatAmount, formatCount, formatNumber, toast } from '@beirut-time/ui/foundation';
import { NAMES, IDENTIFIERS, MEDIA, TEXT, VALUES, type ReviewDataMode } from '../../tests/fixtures/worst-case';
import { ComponentCase } from './case';
import type { BoardCopy } from './copy';
import type { BoardLocale } from './model';
import { boardBoundary } from './boundary';
import { SelectDeliveryCase } from './select-cases';
import { MediaLifecycle } from './media-cases';

export function BasicCases({mode,locale,copy}: {mode:ReviewDataMode; locale:BoardLocale; copy:BoardCopy}) {
  const output = useId(), sample = boardBoundary(mode,locale);
  const [edited,setEdited] = useState<{mode:ReviewDataMode;value:string}|null>(null), [notes,setNotes] = useState<{mode:ReviewDataMode;value:string}|null>(null);
  const [check,setCheck] = useState(false), [otherCheck,setOtherCheck] = useState(true), [radio,setRadio] = useState('collect'), [alerts,setAlerts] = useState(false), [segment,setSegment] = useState('all'), [fold,setFold] = useState(false);
  const [selection,setSelection] = useState<{mode:ReviewDataMode;value:string|null}>({mode,value:null});
  const name = sample.name;
  const value = edited?.mode === mode ? edited.value : name, longText = notes?.mode === mode ? notes.value : sample.description;
  const choices = [{value:'first',label:sample.title},{value:'arabic',label:TEXT.arabicTitle},{value:'one',label:NAMES.oneLetter},{value:'disabled',label:copy.disabled,disabled:true}];
  const options = mode === 'empty' ? [] : mode === 'one' ? choices.slice(0,1) : choices;
  const selected = selection.mode === mode ? selection.value : null;
  return <>
    <ComponentCase id="button" title={copy.headings.button}><div className="bt-board-row">
      <Button>{copy.primary}</Button><Button variant="outline">{copy.secondary}</Button><Button variant="ghost">{copy.quiet}</Button><Button variant="destructive">{copy.remove}</Button>
      <Button disabled>{copy.primary}</Button><Button busy aria-label={copy.busy}>{copy.primary}</Button><Button success aria-label={copy.saved}>{copy.primary}</Button><Button size="icon" aria-label={copy.iconAction}><Watch aria-hidden="true"/></Button>
    </div>
    {(['default','sm'] as const).map(size=><div key={size} className="bt-board-row" data-raised-size={size}>
      <Button raised size={size}>{copy.primary}</Button><Button raised size={size} variant="outline">{copy.secondary}</Button><Button raised size={size} variant="ghost">{copy.quiet}</Button><Button raised size={size} variant="destructive">{copy.remove}</Button>
      <Button raised size={size} disabled>{copy.primary}</Button><Button raised size={size} busy aria-label={copy.busy}>{copy.primary}</Button><Button raised size={size} success aria-label={copy.saved}>{copy.primary}</Button>
      <Button raised size={size} variant="outline"><Watch aria-hidden="true"/>{copy.secondary}</Button><ButtonLink raised size={size} href="#data-preview">{copy.link}</ButtonLink>
    </div>)}
    <div className="bt-board-row">
      <Button raised size="icon" aria-label={copy.iconAction}><Watch aria-hidden="true"/></Button><Button raised size="icon" variant="outline" aria-label={copy.iconAction}><Watch aria-hidden="true"/></Button><Button raised size="icon" variant="destructive" aria-label={copy.remove}><Watch aria-hidden="true"/></Button>
      <Button raised size="icon-sm" aria-label={copy.iconAction}><Watch aria-hidden="true"/></Button><Button raised size="icon-sm" variant="outline" aria-label={copy.iconAction}><Watch aria-hidden="true"/></Button><Button raised size="icon-sm" variant="destructive" aria-label={copy.remove}><Watch aria-hidden="true"/></Button>
    </div>
    <div className="bt-board-row"><Button raised disabled reason={copy.reason}>{copy.primary}</Button><Button raised size="sm" variant="outline" disabled reason={copy.reason}>{copy.secondary}</Button></div>
    </ComponentCase>
    <ComponentCase id="link" title={copy.headings.link}><div className="bt-board-row"><ButtonLink href="#data-preview">{copy.link}</ButtonLink><ButtonLink href="#data-preview" disabled>{copy.disabled}</ButtonLink></div></ComponentCase>
    <ComponentCase id="input" title={copy.headings.input}>
      <Input label={copy.displayName} value={value} onValueChange={next=>setEdited({mode,value:next})} hint={copy.hint} placeholder={copy.placeholder}/>
      <Input label={copy.requiredName} required placeholder={copy.placeholder}/><Input label={copy.readonly} value={IDENTIFIERS.reference} readOnly/><Input label={copy.disabledField} value={name} disabled/>
      <Input label={copy.displayName} value={value} onValueChange={next=>setEdited({mode,value:next})} error={copy.fieldError}/><Input label={copy.price} inputMode="decimal" defaultValue={VALUES.tinyAmount}/>
    </ComponentCase>
    <ComponentCase id="label" title={copy.headings.label}><Label htmlFor={output}>{copy.displayName}</Label><output id={output} className="bt-text">{name || copy.missing}</output></ComponentCase>
    <ComponentCase id="textarea" title={copy.headings.textarea}><Textarea label={copy.notes} value={longText} onValueChange={next=>setNotes({mode,value:next})}/><Textarea label={copy.readonly} value={TEXT.paragraphs} readOnly/><Textarea label={copy.disabledField} value={longText} disabled/><Textarea label={copy.notes} value={longText} onValueChange={next=>setNotes({mode,value:next})} error={copy.fieldError}/></ComponentCase>
    <ComponentCase id="checkbox" title={copy.headings.checkbox}><Checkbox label={copy.consent} checked={check} onCheckedChange={setCheck}/><Checkbox label={copy.consent} checked={otherCheck} onCheckedChange={setOtherCheck}/><Checkbox label={copy.disabled} checked disabled/><Checkbox label={copy.consent} checked={check} onCheckedChange={setCheck} error={!check ? copy.fieldError : undefined}/></ComponentCase>
    <ComponentCase id="radio" title={copy.headings.radio}><fieldset className="bt-board-fieldset"><legend>{copy.headings.radio}</legend><Radio name="board-delivery" value="collect" label={copy.radioOne} checked={radio === 'collect'} onCheckedChange={next=>{if (next) setRadio('collect');}}/><Radio name="board-delivery" value="deliver" label={copy.radioTwo} checked={radio === 'deliver'} onCheckedChange={next=>{if (next) setRadio('deliver');}}/><Radio name="board-disabled-delivery" label={copy.disabled} checked disabled/></fieldset></ComponentCase>
    <ComponentCase id="switch" title={copy.headings.switch}><Switch label={copy.alerts} checked={alerts} onCheckedChange={setAlerts}/><Switch label={copy.disabled} checked disabled/></ComponentCase>
    <ComponentCase id="select" title={copy.headings.select}><Select label={copy.select.placeholder} value={selected} onValueChange={next=>setSelection({mode,value:next})} options={options} messages={copy.select} searchable/><Select label={copy.disabledField} disabled value={options[0]?.value ?? null} onValueChange={()=>{}} options={options} messages={copy.select}/><Select label={copy.select.placeholder} value={selected} onValueChange={next=>setSelection({mode,value:next})} options={options} messages={copy.select} error={copy.fieldError}/><Select label={copy.select.placeholder} value="archived-watch-code" onValueChange={()=>{}} options={options} messages={copy.select}/><Select label={copy.emptyTitle} value={null} onValueChange={()=>{}} options={[]} messages={copy.select} searchable/><SelectDeliveryCase key={`${mode}:${locale}`} copy={copy} options={options}/></ComponentCase>
    <ComponentCase id="segmented" title={copy.headings.segmented}><Segmented label={copy.choiceLabel} locale={locale} value={segment} onValueChange={setSegment} options={[{value:'all',label:copy.all,count:0},{value:'auctions',label:copy.auctions,count:1},{value:'offers',label:copy.offers,count:sample.count}]}/><Segmented label={copy.disabled} locale={locale} value="all" onValueChange={()=>{}} disabled options={[{value:'all',label:copy.all},{value:'offers',label:copy.offers}]}/></ComponentCase>
    <ComponentCase id="skeleton" title={copy.headings.skeleton}><Skeleton size="card"/><Skeleton size="title"/><Skeleton/><RowSkeleton/></ComponentCase>
    <ComponentCase id="avatar" title={copy.headings.avatar}><div className="bt-board-row"><Avatar name={name} label={name || copy.demoAccount} size="compact"/><Avatar name={name} label={name || copy.demoAccount}/><Avatar name={name} label={name || copy.demoAccount} size="large"/></div><div className="bt-board-avatar-grid">{[NAMES.oneLetter,NAMES.long,NAMES.arabic,NAMES.emojiFirst,NAMES.emojiOnly,NAMES.accents,NAMES.spaces].map(person=><div key={person} className="bt-board-person"><Avatar name={person} label={person} size="compact"/><Avatar name={person} label={person}/><Avatar name={person} label={person} size="large"/><span className="bt-text">{person}</span></div>)}</div><div className="bt-board-row"><Avatar name={copy.demoAccount} label={copy.avatarPhoto} src="/demo/watches/omega-x33-mars.jpg"/><Avatar name={copy.demoAccount} label={copy.imageBroken} src={MEDIA.broken.url}/><Avatar name="" label={copy.demoAccount}/></div></ComponentCase>
    <ComponentCase id="image" title={copy.headings.image}><p className="bt-text">{copy.imageNote}</p><div className="bt-board-image-grid"><div><p className="bt-caption">{copy.imagePlaceholder}</p><WatchImage alt={copy.imagePlaceholder}/></div><div><p className="bt-caption">{copy.imageBroken}</p><ImageFrame src={MEDIA.broken.url} alt={copy.imageBroken} width={480} height={360} placeholder={<Watch className="bt-media-glyph" aria-hidden="true"/>} fallback={<span className="bt-text">{copy.imageBroken}</span>}/></div><div><p className="bt-caption">{copy.imageReady}</p><WatchImage src="/demo/watches/omega-x33-mars.jpg" alt={copy.imageAlt}/></div></div><ButtonLink href="/image-credits" variant="ghost">{copy.imageCredit}</ButtonLink><MediaLifecycle copy={copy}/></ComponentCase>
    <ComponentCase id="state" title={copy.headings.state}><State headingLevel={3} title={copy.emptyTitle} body={copy.emptyBody}/><State headingLevel={3} kind="loading" title={copy.loadingTitle} body={copy.loadingBody}/><State headingLevel={3} kind="error" title={copy.errorTitle} body={copy.errorBody}><Button variant="outline" onClick={()=>toast.error(copy.toastError,{description:copy.toastBody})}>{copy.retry}</Button></State></ComponentCase>
    <ComponentCase id="scroll" title={copy.headings.scroll}><ScrollRegion label={copy.headings.scroll}><p className="bt-text">{copy.fits}</p></ScrollRegion><ScrollRegion label={copy.overflows}><p className="bt-text">{TEXT.description}</p><p className="bt-text">{sample.title}</p></ScrollRegion><ScrollRegion label={copy.overflows} axis="horizontal"><div className="bt-board-wide-row"><bdi dir="ltr">{IDENTIFIERS.reference}</bdi><span className="bt-text">{sample.title}</span></div></ScrollRegion></ComponentCase>
    <ComponentCase id="fold" title={copy.headings.fold}><Fold label={copy.foldLabel} open={fold} onOpenChange={setFold}><p className="bt-text">{sample.description}</p></Fold></ComponentCase>
    <ComponentCase id="numbers" title={copy.headings.numbers}><dl className="bt-board-values">{(sample.worst ? [0,1,2,3,12,sample.count,VALUES.publicMinorLimit,null,VALUES.invalidNumber] : mode === 'empty' ? [null] : mode === 'one' ? [1] : [0,1,VALUES.grouped]).map((count,index)=><div key={index}><dt className="bt-caption">{formatNumber(index+1,locale)}</dt><dd className="bt-text">{formatCount(count,locale,copy.counts,copy.missing)}</dd></div>)}</dl><p className="bt-number bt-ltr">{formatAmount(VALUES.amount,locale,'USD',copy.missing)}</p><p className="bt-number bt-ltr">{formatAmount('9000000000000000.99',locale,'LBP',copy.missing)}</p><p className="bt-text">{formatAmount(null,locale,'USD',copy.missing)}</p></ComponentCase>
    <ComponentCase id="card" title={copy.headings.card}><Card><h3 className="bt-heading">{sample.title}</h3><p className="bt-text">{copy.cardBody}</p><bdi className="bt-number" dir="ltr">{IDENTIFIERS.reference}</bdi></Card></ComponentCase>
    <ComponentCase id="badge" title={copy.headings.badge}><div className="bt-board-row"><Badge>{copy.badgeNeutral}</Badge><Badge tone="success">{copy.badgeSuccess}</Badge><Badge tone="warning">{copy.badgeWarning}</Badge><Badge tone="error">{copy.badgeError}</Badge></div></ComponentCase>
  </>;
}
