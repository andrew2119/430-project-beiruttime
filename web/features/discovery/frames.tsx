import { Card } from '@beirut-time/ui/foundation';
import { HeaderShape, PageShape, ShapeBadge, ShapeControl, ShapeLine } from '@/shell/foundation/page-shape';

/** One search page answers twelve listings, so the first frame holds twelve card slots. */
export const BROWSE_PAGE_SIZE = 12;

/** A listing card before its answer, drawn with the card's own containers: the photo slot, the meta line
 * with its sale badge, the title, the model line, the price and the compare line. The listing card's own
 * class sets its edge and fill over the card recipe, so the slot is the card's size. */
function CardSlot() {
  return <Card className="discovery-watch-card"><div className="discovery-card-link"><div className="discovery-photo"/><div className="discovery-card-copy">
    <div className="discovery-card-meta"><ShapeLine width="short"/><ShapeBadge/></div>
    <h3><ShapeLine width="long"/></h3><p><ShapeLine/></p>
    <div><small className="discovery-help"><ShapeLine width="short"/></small><strong className="discovery-card-price"><ShapeLine width="short"/></strong></div>
  </div></div><div className="discovery-card-copy"><span className="discovery-shape-check"><ShapeLine width="long"/></span></div></Card>;
}

function CardSlots() {
  return <div className="discovery-grid">{Array.from({length: BROWSE_PAGE_SIZE}, (_, i) => <CardSlot key={i}/>)}</div>;
}

/** The result grid while its answer is on the way, under a header that is already real. */
export function GridSkeleton({label}: {label: string}) {
  return <div role="status" aria-label={label} aria-busy="true"><div aria-hidden="true"><CardSlots/></div></div>;
}

/** The search field, the filters link and the sort row, collapsed as an address without filters draws them. */
function SearchTools() {
  return <div className="discovery-filter-content">
    <div className="discovery-search-row"><ShapeControl width="full"/><ShapeControl width="short"/></div>
    <div className="ui-filter-link discovery-shape-link"><ShapeLine width="short"/></div>
    <div className="discovery-sort-row">
      {[0, 1].map(field => <div key={field} className="discovery-field"><span className="discovery-shape-label"><ShapeLine width="short"/></span><ShapeControl width="full"/></div>)}
      <ShapeControl width="short"/>
    </div>
  </div>;
}

/** The listings page before its first answer: the same header, tools and grid slots the answer fills. */
export function WatchesFrame({copy}: {copy: {loading: string; title: string; eyebrow: string; intro: string}}) {
  return <PageShape label={copy.loading} header={<div className="discovery-filter"><HeaderShape title={copy.title} lead={copy.eyebrow} count={copy.intro} tools={<SearchTools/>}/></div>}><div className="discovery-page"><section>
    <div className="discovery-results-head"><h2><ShapeLine width="short"/></h2><div className="ui-filter-link discovery-shape-link"><ShapeLine width="short"/></div></div>
    <CardSlots/>
  </section></div></PageShape>;
}

/** One listing before its first answer: the photo, the price and the first details where they will land. */
export function WatchFrame({label}: {label: string}) {
  return <PageShape label={label} header={<HeaderShape count actions={<><ShapeBadge/><ShapeControl/></>}/>}>
    <div className="discovery-page"><div className="discovery-detail-grid">
      <section className="discovery-gallery"><div className="discovery-hero-photo"><div className="discovery-photo"/></div></section>
      <div className="discovery-detail-copy">
        <Card className="discovery-sale"><p className="discovery-help"><ShapeLine width="short"/></p><strong><ShapeLine size="title"/></strong></Card>
        <Card className="discovery-detail-section"><h2><ShapeLine width="short"/></h2><p><ShapeLine width="full"/></p><p><ShapeLine width="long"/></p><p><ShapeLine/></p></Card>
      </div>
    </div></div>
  </PageShape>;
}
