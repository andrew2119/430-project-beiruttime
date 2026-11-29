import { Card } from '@beirut-time/ui/foundation';
import { HeaderShape, PageShape, ShapeControl, ShapeLine } from '@/shell/foundation/page-shape';
import { getLocale } from '@/shell/locale';
import en from '@/features/business/en.json';
import ar from '@/features/business/ar.json';

/** One directory row: three business cards side by side on a wide screen, stacked on a phone. */
const CARD_SLOTS = 3;

/** A business card before its answer: its kind, name, onboarding line, capabilities and record line. */
function CardSlot() {
  return <Card className="business-card"><p className="business-eyebrow"><ShapeLine width="short"/></p><h2><ShapeLine width="long"/></h2>
    <p><ShapeLine/></p><ul><li><ShapeLine/></li><li><ShapeLine width="short"/></li></ul><small><ShapeLine width="long"/></small></Card>;
}

/** The business directory before its first answer, under the header and the directory tab every visitor has. */
export default async function BusinessLoading() {
  const t = (await getLocale()) === 'ar' ? ar : en;
  return <PageShape label={t.loading} header={<HeaderShape title={t.title} lead={t.intro} tabs={<div className="business-tabs"><ShapeControl width="long"/></div>}/>}>
    <div className="business-content"><div className="business-grid">{Array.from({length: CARD_SLOTS}, (_, i) => <CardSlot key={i}/>)}</div></div>
  </PageShape>;
}
