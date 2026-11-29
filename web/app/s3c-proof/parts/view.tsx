'use client';
import { useState } from 'react';
import { BadgeCheck, ReceiptText } from 'lucide-react';
import { AnimatedList, Badge, Button, Card as RootCard, CardHead as RootCardHead, FilterChips, ImageFrame as RootImageFrame, LoadingRows, RowSkeleton as RootRowSkeleton, SectionState, Skeleton as RootSkeleton } from '@beirut-time/ui';
import { Card, CardActions, CardHead, Facts, MiddleTruncate, NumberFlowStill, State, StatusChip, type ChipHue, type Fact } from '@beirut-time/ui/foundation';
import { useLocale } from '@/shell/locale-context';

export type DataSet = 'demo'|'worst'|'empty'|'one';
type Copy = {title:string; description:string; status:string; count:number; facts:Fact[]; chips:{key:string; label:string}[]; emails:string[]; files:string[]; amounts:number[]; stateTitle:string; stateBody:string; action:string; second:string; rows:{id:string; name:string}[]};

const en:Record<DataSet,Copy> = {
  demo:{title:'Seller details', description:'Checked by the desk this week.', status:'Verified', count:12,
    facts:[{label:'Reference', value:'5711/1A'}, {label:'Seller', value:'Karim Haddad'}, {label:'Email', value:'karim@beiruttime.example'}, {label:'Price', value:'$4,250.00'}],
    chips:[{key:'brand', label:'Rolex'}, {key:'price', label:'Under $5,000'}],
    emails:['karim@beiruttime.example'], files:['inspection.pdf'], amounts:[4250], stateTitle:'No quotes yet', stateBody:'Create a quote to see it here.', action:'Edit', second:'Share', rows:[{id:'a', name:'Datejust 36'}, {id:'b', name:'Speedmaster'}, {id:'c', name:'Tank Must'}]},
  worst:{title:'Patek Philippe Nautilus 5711/1A-010 blue dial in stainless steel, full set with box and papers', description:'Checked by the desk on 14 November after the second inspection, with the service history confirmed by the brand boutique in Beirut and the papers matched against the case number.', status:'Awaiting the buyer’s second payment confirmation', count:1284,
    facts:[{label:'Service history last confirmed by', value:'Aleksandra Wiśniewska-Kowalczyk'}, {label:'Email', value:'bartholomew.fitzgerald@northwind-industries-holdings.example.com'}, {label:'Price', value:'$1,234,567,890.00'}, {label:'Reference', value:'5711/1A-010-BLUE-DIAL-STAINLESS-STEEL-2021'}, {label:'Seller', value:'Jo'}, {label:'Notes', value:''}],
    chips:[{key:'brand', label:'Audemars Piguet Royal Oak Offshore Chronograph'}, {key:'price', label:'$10,000 to $25,000'}, {key:'case', label:'Stainless steel'}, {key:'year', label:'2019 to 2024'}, {key:'papers', label:'Box and papers'}, {key:'city', label:'Beirut'}, {key:'size', label:'41 mm'}, {key:'movement', label:'Automatic'}],
    emails:['bartholomew.fitzgerald@northwind-industries-holdings.example.com', 'jo@b.co', 'no-at-sign-address', 'a@'], files:['Q3-inspection-report-final-revised-signed-by-both-parties-v12.pdf', '.env', 'photo', 'IMG_20241114_093512_HDR_PORTRAIT_MODE_EDITED.jpeg'], amounts:[1234567890.5, 0, -2500], stateTitle:'We could not load the quote history for this account because the pricing desk did not answer in time', stateBody:'Nothing was changed. Try again in a moment, or open the quote from the link in your inbox, which still works while the history is unavailable.', action:'Request another inspection', second:'Send the papers to the buyer again', rows:[{id:'a', name:'Patek Philippe Nautilus 5711/1A-010 blue dial in stainless steel'}, {id:'b', name:'Jo'}, {id:'c', name:'Grand Seiko SBGA211 “Snowflake” Spring Drive'}]},
  empty:{title:'Seller details', description:'', status:'', count:0, facts:[], chips:[], emails:[], files:[], amounts:[0], stateTitle:'No quotes yet', stateBody:'', action:'Edit', second:'Share', rows:[]},
  one:{title:'Seller details', description:'Checked by the desk this week.', status:'Verified', count:1, facts:[{label:'Seller', value:'Jo'}], chips:[{key:'brand', label:'Rolex'}], emails:['jo@b.co'], files:['a.pdf'], amounts:[1], stateTitle:'1 quote', stateBody:'One quote is waiting.', action:'Edit', second:'Share', rows:[{id:'a', name:'Datejust 36'}]},
};
const ar:Record<DataSet,Copy> = {
  ...en,
  demo:{...en.demo, title:'تفاصيل البائع', description:'تحقق منها المكتب هذا الأسبوع.', status:'موثّق', facts:[{label:'المرجع', value:'5711/1A'}, {label:'البائع', value:'كريم حداد'}, {label:'البريد', value:<MiddleTruncate text="karim@beiruttime.example" kind="email"/>, key:'mail'}, {label:'السعر', value:'٤٬٢٥٠٫٠٠ US$'}], chips:[{key:'brand', label:'رولكس'}, {key:'price', label:'أقل من ٥٬٠٠٠ US$'}], stateTitle:'لا عروض أسعار بعد', stateBody:'أنشئ عرض سعر ليظهر هنا.', action:'تعديل', second:'مشاركة', rows:[{id:'a', name:'ديت جست ٣٦'}, {id:'b', name:'سبيدماستر'}, {id:'c', name:'تانك ماست'}]},
  worst:{...en.worst, title:'باتيك فيليب نوتيلوس 5711/1A-010 بميناء أزرق من الفولاذ المقاوم للصدأ، طقم كامل مع العلبة والأوراق', description:'تحقق منها المكتب في ١٤ تشرين الثاني بعد الفحص الثاني، مع تأكيد سجل الصيانة من متجر العلامة في بيروت ومطابقة الأوراق مع رقم العلبة.', status:'بانتظار تأكيد الدفعة الثانية من المشتري', facts:[{label:'آخر من أكّد سجل الصيانة', value:'ألكسندرا فيشنيفسكا-كوفالتشيك'}, {label:'البريد', value:'bartholomew.fitzgerald@northwind-industries-holdings.example.com'}, {label:'السعر', value:'١٬٢٣٤٬٥٦٧٬٨٩٠٫٠٠ US$'}, {label:'المرجع', value:'5711/1A-010-BLUE-DIAL-STAINLESS-STEEL-2021'}, {label:'البائع', value:'جو'}, {label:'ملاحظات', value:''}], chips:[{key:'brand', label:'أوديمار بيغيه رويال أوك أوفشور كرونوغراف'}, {key:'price', label:'من ١٠٬٠٠٠ إلى ٢٥٬٠٠٠ US$'}, {key:'case', label:'فولاذ مقاوم للصدأ'}, {key:'year', label:'من ٢٠١٩ إلى ٢٠٢٤'}, {key:'papers', label:'العلبة والأوراق'}, {key:'city', label:'بيروت'}, {key:'size', label:'٤١ مم'}, {key:'movement', label:'أوتوماتيكي'}], files:['تقرير-الفحص-النهائي-المعدّل-الموقّع-من-الطرفين-النسخة-١٢.pdf', '.env', 'صورة', 'IMG_20241114_093512_HDR_PORTRAIT_MODE_EDITED.jpeg'], stateTitle:'تعذّر تحميل سجل عروض الأسعار لهذا الحساب لأن مكتب التسعير لم يستجب في الوقت المحدد', stateBody:'لم يتغيّر شيء. حاول مجددًا بعد قليل، أو افتح عرض السعر من الرابط في صندوقك، فهو يعمل حتى عندما يتعذّر السجل.', action:'طلب فحص آخر', second:'إرسال الأوراق إلى المشتري مجددًا', rows:[{id:'a', name:'باتيك فيليب نوتيلوس 5711/1A-010 بميناء أزرق'}, {id:'b', name:'جو'}, {id:'c', name:'غراند سيكو SBGA211 «سنوفليك» سبرينغ درايف'}]},
  empty:{...en.empty, title:'تفاصيل البائع', stateTitle:'لا عروض أسعار بعد', action:'تعديل', second:'مشاركة'},
  one:{...en.one, title:'تفاصيل البائع', description:'تحقق منها المكتب هذا الأسبوع.', status:'موثّق', facts:[{label:'البائع', value:'جو'}], chips:[{key:'brand', label:'رولكس'}], files:['ملف.pdf'], stateTitle:'عرض سعر واحد', stateBody:'عرض سعر واحد بانتظارك.', action:'تعديل', second:'مشاركة', rows:[{id:'a', name:'دايت جاست ٣٦'}]},
};
const hues:readonly ChipHue[] = ['green','orange','blue','pink','neutral'];

function Toggle({data}:{data:DataSet}) {
  return <nav aria-label="Data" style={{position:'fixed', insetBlockEnd:12, insetInlineStart:'50%', translate:'-50% 0', display:'flex', gap:2, padding:3, borderRadius:999, background:'#e5e5e5', font:'12px system-ui', zIndex:50}}>
    {(['demo','worst','empty','one'] as const).map(set => <a key={set} href={`?data=${set}`} style={{padding:'4px 10px', borderRadius:999, background:set === data ? '#fff' : 'transparent', color:'#111', textDecoration:'none'}}>{set === 'demo' ? 'Demo data' : set === 'worst' ? 'Worst case' : set === 'empty' ? 'Empty' : 'One'}</a>)}
  </nav>;
}

export function PartsProof({data}:{data:DataSet}) {
  const locale = useLocale();
  const copy = (locale === 'ar' ? ar : en)[data];
  const [chips, setChips] = useState(copy.chips), [amount, setAmount] = useState(copy.amounts[0] ?? 0);
  const count = new Intl.NumberFormat(locale === 'ar' ? 'ar' : 'en').format(copy.count);
  return <main style={{display:'grid', gap:16, padding:'16px 16px 64px', maxInlineSize:960, marginInline:'auto'}}>
    <Card as="section" aria-label="Card head">
      <CardHead title={copy.title} icon={ReceiptText} count={count} status={copy.status ? <StatusChip hue="orange">{copy.status}</StatusChip> : undefined} description={copy.description || undefined} actions={<><Button chonk variant="outline" size="sm">{copy.action}</Button><Button chonk size="sm">{copy.second}</Button></>}/>
      {copy.facts.length ? <Facts items={copy.facts}/> : <State kind="empty" title={copy.stateTitle} headingLevel={3}/>}
      <CardActions main={<><Button chonk size="sm">{copy.second}</Button><Button chonk variant="outline" size="sm">{copy.action}</Button></>}><Button chonk variant="outline" size="sm">{copy.action}</Button></CardActions>
    </Card>
    <div style={{display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap:16}}>
      <Card><CardHead title={copy.title} icon={BadgeCheck} headingLevel={3}/><div style={{display:'flex', flexWrap:'wrap', gap:8}}>{hues.map(hue => <StatusChip key={hue} hue={hue}>{copy.status || hue}</StatusChip>)}</div></Card>
      <Card><CardHead title="MiddleTruncate" headingLevel={3}/><div style={{display:'grid', gap:6, maxInlineSize:240}}>{copy.emails.map(text => <MiddleTruncate key={text} text={text} kind="email"/>)}{copy.files.map(text => <MiddleTruncate key={text} text={text} kind="file"/>)}</div></Card>
      <Card><CardHead title="NumberFlow" headingLevel={3}/><div style={{display:'grid', gap:8}}><NumberFlowStill value={amount} locale={locale === 'ar' ? 'ar' : 'en'} format={{style:'currency', currency:'USD'}}/>{copy.amounts.map(value => <NumberFlowStill key={value} value={value} locale={locale === 'ar' ? 'ar' : 'en'} format={{style:'currency', currency:'USD'}}/>)}<Button variant="outline" size="sm" onClick={() => setAmount(value => value + 1250)}>+1,250</Button></div></Card>
    </div>
    <div style={{display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(min(100%, 280px), 1fr))', gap:16}}>
      <State kind="empty" title={copy.stateTitle} body={copy.stateBody}/>
      <State kind="error" title={copy.stateTitle} body={copy.stateBody}><Button chonk variant="outline" size="sm">{copy.action}</Button></State>
      <State kind="loading" title={copy.stateTitle}/>
      <State kind="locked" title={copy.stateTitle} body={copy.stateBody}><Button chonk size="sm">{copy.second}</Button></State>
    </div>
    <RootCard className="l07-stack"><RootCardHead title={copy.title} icon={ReceiptText} count={count}/>
      <FilterChips chips={chips} count={`${count} watches`} onRemove={key => setChips(current => current.filter(chip => chip.key !== key))} onClearAll={() => setChips([])} labels={{activeFilters:'Active filters', clearAll:locale === 'ar' ? 'مسح الكل' : 'Clear all', remove:label => `Remove ${label}`}}/>
      <div style={{display:'flex', flexWrap:'wrap', gap:8}}>{(['green','orange','blue','pink','neutral'] as const).map(hue => <Badge key={hue} hue={hue}>{copy.status || hue}</Badge>)}</div>
      <AnimatedList items={copy.rows} getKey={row => row.id} empty={<SectionState title={copy.stateTitle} body={copy.stateBody || undefined}/>}>{row => <RootCard className="l07-actions"><span>{row.name}</span></RootCard>}</AnimatedList>
    </RootCard>
    <RootCard className="l07-stack"><RootCardHead title="Loading" icon={ReceiptText}/>
      <div style={{display:'flex', gap:16, alignItems:'start', flexWrap:'wrap'}}>
        <div style={{position:'relative', inlineSize:160, blockSize:160, borderRadius:12, overflow:'hidden'}}><RootImageFrame src={null} alt={copy.title} placeholder={<ReceiptText aria-hidden="true"/>} className="ui-image-frame-fill"/></div>
        <RootImageFrame src={null} alt={copy.title} width={120} height={90} placeholder={<ReceiptText aria-hidden="true"/>}/>
        <RootSkeleton className="aspect-square" /><RootSkeleton className="h-4 w-4/5"/>
      </div>
      <RootRowSkeleton/><RootRowSkeleton media="avatar-square"/><RootRowSkeleton media="cover"/>
      <LoadingRows label="Loading"/>
      <RootSkeleton label="Loading page"/>
    </RootCard>
    <Toggle data={data}/>
  </main>;
}
