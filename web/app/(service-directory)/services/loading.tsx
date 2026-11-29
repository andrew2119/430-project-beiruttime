import { Card, State } from '@beirut-time/ui/foundation';
import { HeaderShape, PageShape, ShapeControl, ShapeLine } from '@/shell/foundation/page-shape';
import { ShapeChoices } from '@/shell/foundation/shape-choices';
import { getLocale } from '@/shell/locale';
import en from '@/features/service-directory/en.json';
import ar from '@/features/service-directory/ar.json';

/** The first directory answer holds a short list, so the frame keeps three business card slots. */
const CARD_SLOTS = 3;

/** A business card before its answer: the seal and kind, the name, the scope line, the capability badges
 * and the button that opens the business. */
function CardSlot() {
  return <Card className="directory-business"><div className="directory-business-type"><span className="directory-seal bt-placeholder"/><p className="eyebrow"><ShapeLine width="short"/></p></div>
    <h2><ShapeLine width="long"/></h2><p className="directory-muted"><ShapeLine width="full"/></p>
    <ul className="directory-capabilities"><li><ShapeControl width="short"/></li><li><ShapeControl width="short"/></li></ul><ShapeControl width="long"/></Card>;
}

/** The services directory before its first answer: the header with its two purposes and notice, the list
 * of businesses and the panel that waits for a choice, all where the answer draws them. */
export default async function ServicesLoading() {
  const locale = await getLocale();
  const t = locale === 'ar' ? ar : en;
  const purposes = <ShapeChoices label={t.capability} locale={locale} choices={[{value: 'servicing', label: t.servicing}, {value: 'customization', label: t.customization}]}/>;
  return <PageShape label={t.loading} header={<HeaderShape title={t.title} lead={t.eyebrow} count={t.intro} tabs={purposes} notice={<p className="bt-text">{t.notice}</p>}/>}>
    <div className="bt-arrive"><div className="directory-columns">
      <section className="directory-list"><div className="directory-list-heading"><p>{t.businesses}</p><ShapeControl width="long"/></div>
        {Array.from({length: CARD_SLOTS}, (_, i) => <CardSlot key={i}/>)}</section>
      <aside className="directory-detail"><State title={t.select} body={t.scope}/></aside>
    </div></div>
  </PageShape>;
}
