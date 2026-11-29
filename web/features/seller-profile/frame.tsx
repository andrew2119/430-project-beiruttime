import { Card, Skeleton } from '@beirut-time/ui/foundation';
import { HeaderShape, PageShape, ShapeControl, ShapeLine } from '@/shell/foundation/page-shape';

/** The profile's four cards before their answer: who the seller is, released sales, reviews and listings,
 * each with its heading and first lines where they will land. */
export function SellerCards() {
  return <>
    <Card><Skeleton size="avatar"/><h2 className="bt-heading"><ShapeLine width="long"/></h2>
      <p><ShapeLine width="short"/></p><p><ShapeLine/></p><p><ShapeLine/></p><p><ShapeLine/></p></Card>
    {[0, 1, 2].map(card => <Card key={card}><h2 className="bt-heading"><ShapeLine/></h2><p><ShapeLine width="short"/></p></Card>)}
  </>;
}

/** A seller profile before its first answer: the header with its three page controls, and the cards. */
export function SellerFrame({label, title}: {label: string; title: string}) {
  return <PageShape label={label} header={<HeaderShape title={title} actions={<div><ShapeControl/><ShapeControl/><ShapeControl/></div>}/>}><SellerCards/></PageShape>;
}
