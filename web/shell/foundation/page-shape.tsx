import type { ReactNode } from 'react';
import { Skeleton } from '@beirut-time/ui/foundation';
import './page-shape.css';

type Width = 'short' | 'mid' | 'long' | 'full';

/** One line of text not yet answered: as tall as a line of the element around it, so the words land without moving anything. */
export function ShapeLine({width = 'mid', size = 'text'}: {width?: Width; size?: 'text' | 'title'}) {
  return <span className="bt-shape-line" data-width={width}><Skeleton size={size}/></span>;
}

/** The footprint of a control not yet drawn: a button, a field or a tab. The box is the control's target and
 * the drawn face is the control's own height, the same split the header's controls use. A full one takes the
 * free room of its row. */
export function ShapeControl({width = 'mid'}: {width?: Width}) {
  return <span aria-hidden="true" className="bt-shape-control" data-width={width}><span className="bt-placeholder"/></span>;
}

/** A status chip not yet answered, in the chip's own box: its padding, its line of caption type and its round ends. */
export function ShapeBadge() {
  return <span aria-hidden="true" className="bt-placeholder bt-shape-mark"><span className="bt-shape-hold"/></span>;
}

/** The page header before its answer, in the header's own geometry: the same zone, rows and gaps, with
 * placeholders where the words and controls will be. A title, lead or count that is fixed page copy, not
 * part of the answer, is drawn as its words, so it lands without moving and a paragraph keeps the lines it
 * will wrap to. The header keeps its own entrance. */
export function HeaderShape({title, lead = false, count = false, actions, tools, tabs, notice}: {title?: string; lead?: boolean | string; count?: boolean | string; actions?: ReactNode; tools?: ReactNode; tabs?: ReactNode; notice?: ReactNode}) {
  return <div className="bt-page-header hx-wrap hx-sys hx-onpage" aria-hidden="true"><div className="hx-zone">
    <div className="hx-head" data-opt="A" data-nav={tabs ? '' : undefined}>
      {lead && <div className="hx-lead">{lead === true ? <ShapeLine width="long"/> : lead}</div>}
      <div className="hx-titlerow">
        <div className="hx-ident"><div className="hx-tblock"><div className="hx-titleline"><div className="hx-title">{title ?? <ShapeLine size="title"/>}</div></div>{count && <p className="hx-count">{count === true ? <ShapeLine width="long"/> : count}</p>}</div></div>
        <div className="hx-actions">{actions}</div>
      </div>
      {tools && <div className="hx-row hx-tools-row">{tools}</div>}
      {tabs && <div className="hx-navrow">{tabs}</div>}
    </div>{notice}
  </div></div>;
}

/** A page before its first answer: one status for assistive technology, and a drawing in the page's final
 * geometry that it skips. The drawing uses the page's own containers, so their rules size it. */
export function PageShape({label, header, children}: {label: string; header: ReactNode; children: ReactNode}) {
  return <section className="bt-page bt-page-wait" role="status" aria-label={label} aria-busy="true">
    {header}<div className="bt-page-body" aria-hidden="true">{children}</div>
  </section>;
}
