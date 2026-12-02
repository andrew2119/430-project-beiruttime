import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { readFileSync } from 'node:fs';
import { Package } from 'lucide-react';
import { Card, CardActions, CardHead, Facts, MiddleTruncate, NumberFlowLazy, NumberFlowStill, State, StatusChip, auditCardActions, splitMiddle, useMountFocus } from '@beirut-time/ui/foundation';
import { AnimatedList as RootList, Badge as RootBadge, Card as RootCard, FilterChips } from '@beirut-time/ui';

const css = readFileSync(new URL('../styles/bt-components.css', import.meta.url), 'utf8');
const rule = (selector:string) => {
  const at = css.indexOf(`:where(${selector}) {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf('}', at));
};
const longTitle = 'Patek Philippe Nautilus 5711/1A-010 Steel Blue Dial, Full Set With Box And Papers, 2021';
const longEmail = 'bartholomew.fitzgerald@northwind-industries-holdings.example.com';

describe('cards draw one recipe with one ring and no border', () => {
  it('draws the foundation card and the root card with the same recipe class', () => {
    expect(renderToStaticMarkup(<Card as="section" aria-label="Order">x</Card>)).toBe('<section aria-label="Order" class="bt-card">x</section>');
    const root = renderToStaticMarkup(<RootCard role="region" aria-label="Order" data-offer-id="offer-1">x</RootCard>);
    expect(root).toContain('class="bt-card ui-card"');
    expect(root).toContain('data-offer-id="offer-1"');
    expect(root).toContain('role="region"');
  });
  it('pads 16 by 20, keeps a hairline ring and never a border, in both themes', () => {
    const card = rule('.bt-card');
    expect(card).toContain('padding: var(--bt-pad-card-block) var(--bt-pad-card-inline)');
    expect(card).toContain('box-shadow: var(--bt-shadow-hairline)');
    expect(card).not.toMatch(/\bborder(?:-width|-color|-style)?:/);
    expect(css).not.toMatch(/\[data-theme="dark"\] \.bt-card\) \{[^}]*border/);
  });
});

describe('card head', () => {
  it('names the card with the chosen heading level and keeps count, status and actions in their parts', () => {
    const html = renderToStaticMarkup(<CardHead title={longTitle} icon={Package} count="1,284" status={<StatusChip hue="orange">Waiting</StatusChip>} description="Two lines at most" headingLevel={3} actions={<button type="button">Edit</button>}/>);
    expect(html).toMatch(/^<div class="bt-card-head"><span class="bt-card-icon" aria-hidden="true">/);
    expect(html).toContain(`<h3 class="bt-card-title">${longTitle}<span class="bt-card-count">1,284</span>`);
    expect(html).toContain('<p class="bt-description bt-card-description">Two lines at most</p>');
    expect(html).toContain('<div class="bt-card-end"><button type="button">Edit</button></div>');
  });
  it('leaves out every optional part that is missing instead of drawing an empty box', () => {
    const html = renderToStaticMarkup(<CardHead title="Order" count={false} description={false} actions={null}/>);
    expect(html).toBe('<div class="bt-card-head"><div class="bt-card-titles"><h2 class="bt-card-title">Order</h2></div></div>');
  });
  it('lets a long title wrap at any point while the icon and the end never shrink', () => {
    expect(rule('.bt-card-head .bt-card-title')).toContain('overflow-wrap: anywhere');
    expect(rule('.bt-card-titles')).toContain('min-inline-size: 0');
    expect(rule('.bt-card-icon')).toContain('flex: none');
    expect(rule('.bt-card-end')).toContain('flex: none');
  });
  it('tracks the title in a little in English only and keeps the count figures one width', () => {
    expect(rule('.bt-card-head .bt-card-title')).toContain('letter-spacing: -0.01em');
    expect(rule('[lang="ar"] .bt-card-head .bt-card-title')).toContain('letter-spacing: 0');
    expect(rule('.bt-card-count')).toContain('font-variant-numeric: tabular-nums');
  });
});

describe('labelled fields', () => {
  it('draws a description list with one label and one value per row', () => {
    const html = renderToStaticMarkup(<Facts aria-label="Watch" items={[{label:'Reference', value:'5711/1A-010'}, {label:'Email', value:<MiddleTruncate text={longEmail} kind="email"/>}]}/>);
    expect(html).toMatch(/^<dl class="bt-facts" aria-label="Watch">/);
    expect(html.match(/<div class="bt-fact"><dt class="bt-fact-label">/g)).toHaveLength(2);
    expect(html).toContain('<dd class="bt-fact-value">5711/1A-010</dd>');
  });
  it('keeps every row at least 22px tall with a 12px label', () => {
    expect(rule('.bt-fact')).toContain('min-block-size: calc(var(--bt-space-5) + var(--bt-space-half))');
    expect(rule('.bt-fact-label')).toContain('font-size: var(--bt-text-caption)');
    expect(rule('.bt-fact')).toContain('minmax(0, 1fr)');
  });
  it('asks for a key when a label is not plain text and refuses two rows with one key', () => {
    expect(() => renderToStaticMarkup(<Facts items={[{label:<b>Price</b>, value:'1'}]}/>)).toThrow(/needs a key/);
    expect(() => renderToStaticMarkup(<Facts items={[{label:'Price', value:'1'}, {label:'Price', value:'2'}]}/>)).toThrow(/share the key "Price"/);
    expect(renderToStaticMarkup(<Facts items={[{label:<b>Price</b>, value:'1', key:'price'}, {label:'Price', value:'2', key:'price-after'}]}/>)).toContain('<b>Price</b>');
  });
});

describe('status chips', () => {
  it('names the status in words beside a hidden hue dot, with the words as hover text', () => {
    const html = renderToStaticMarkup(<StatusChip hue="green">Awaiting the seller confirmation of shipment</StatusChip>);
    expect(html).toBe('<span class="bt-badge" data-hue="green"><span class="bt-badge-dot" aria-hidden="true"></span><span class="bt-badge-label" title="Awaiting the seller confirmation of shipment">Awaiting the seller confirmation of shipment</span></span>');
    expect(renderToStaticMarkup(<StatusChip><b>Live</b></StatusChip>)).not.toContain('title=');
  });
  it('draws the root badge as the same chip, keeping its page hook', () => {
    for (const hue of ['green', 'orange', 'blue', 'pink', 'neutral'] as const) {
      expect(renderToStaticMarkup(<RootBadge hue={hue}>Ready</RootBadge>)).toContain(`class="bt-badge ui-badge" data-hue="${hue}"`);
    }
  });
  it('never wraps or shrinks a chip; a label too long for its space ends in an ellipsis', () => {
    expect(rule('.bt-badge')).toContain('line-height: 1rem');
    expect(rule('.bt-badge')).toContain('flex-shrink: 0');
    expect(rule('.bt-badge')).toContain('max-inline-size: 100%');
    expect(rule('.bt-badge-label')).toContain('text-overflow: ellipsis');
    expect(rule('.bt-badge-dot')).toContain('flex: none');
  });
});

describe('card actions', () => {
  it('allows one raised primary, a raised secondary beside it and small raised extras', () => {
    expect(auditCardActions([{raised:true}, {raised:true, variant:'outline'}, {raised:true, variant:'ghost', size:'sm'}])).toEqual([]);
  });
  it('reports a second primary, a flat action, a large lone secondary and a destructive action', () => {
    expect(auditCardActions([{raised:true}, {raised:true}])).toEqual(['second-primary']);
    expect(auditCardActions([{variant:'outline', size:'sm'}])).toEqual(['flat-action']);
    expect(auditCardActions([{raised:true, variant:'outline'}])).toEqual(['large-secondary']);
    expect(auditCardActions([{raised:true, variant:'destructive'}])).toEqual(['destructive-action']);
    expect(auditCardActions([{raised:true}, {raised:true, variant:'destructive'}])).toEqual(['destructive-action']);
    expect(auditCardActions([{raised:true, variant:'destructive', size:'sm'}])).toEqual(['destructive-action']);
  });
  it('groups the row under a name only when it is given one', () => {
    expect(renderToStaticMarkup(<CardActions main={<button type="button">Pay</button>}/>)).toBe('<div class="bt-card-actions"><button type="button">Pay</button></div>');
    expect(renderToStaticMarkup(<CardActions aria-label="Order actions" main="a">b</CardActions>)).toContain('role="group" aria-label="Order actions"');
  });
});

describe('section states', () => {
  it('announces a failure as an alert and a wait politely, and stays silent when empty', () => {
    expect(renderToStaticMarkup(<State kind="error" title="Could not load"/>)).toContain('role="alert"');
    const loading = renderToStaticMarkup(<State kind="loading" title="Loading"/>);
    expect(loading).toContain('role="status"');
    expect(loading).toContain('aria-busy="true"');
    expect(renderToStaticMarkup(<State title="No watches yet"/>)).not.toContain('role=');
    expect(renderToStaticMarkup(<State title="Saved" live/>)).toContain('role="status"');
  });
  it('draws no empty body and no empty action row', () => {
    const html = renderToStaticMarkup(<State kind="locked" title="Sign in to see prices" body=""/>);
    expect(html).toContain('data-kind="locked"');
    expect(html).not.toContain('bt-state-body');
    expect(html).not.toContain('bt-state-actions');
  });
});

describe('middle truncation', () => {
  it('keeps the domain of an email and the extension of a file name whole', () => {
    expect(splitMiddle(longEmail, 'email')).toEqual(['bartholomew.fitzgerald', '@northwind-industries-holdings.example.com']);
    expect(splitMiddle('Q3-report-final-v12.pdf', 'file')).toEqual(['Q3-report-final-v12', '.pdf']);
    expect(splitMiddle('archive.tar.gz', 'file')).toEqual(['archive.tar', '.gz']);
  });
  it('treats a value without the mark, or with it first, as one part', () => {
    expect(splitMiddle('no-at-sign-address', 'email')).toEqual(['no-at-sign-address', '']);
    expect(splitMiddle('.env', 'file')).toEqual(['.env', '']);
    expect(splitMiddle('a@', 'email')).toEqual(['a', '@']);
    expect(renderToStaticMarkup(<MiddleTruncate text="photo" kind="file"/>)).not.toContain('bt-middle-truncate-tail');
  });
  it('keeps the whole value in the text and the hover text, left to right in both languages', () => {
    const html = renderToStaticMarkup(<MiddleTruncate text={longEmail} kind="email"/>);
    expect(html).toBe(`<span class="bt-middle-truncate" dir="ltr" title="${longEmail}" data-verbatim=""><span class="bt-middle-truncate-head">bartholomew.fitzgerald</span><span class="bt-middle-truncate-tail">@northwind-industries-holdings.example.com</span></span>`);
    expect(rule('.bt-middle-truncate-tail')).toContain('flex: none');
  });
});

describe('rolling figures', () => {
  it('draws plain text first, in either language', () => {
    expect(renderToStaticMarkup(<NumberFlowStill value={1234567890.5} locale="en" format={{style:'currency', currency:'USD'}}/>)).toBe('<span class="bt-number-flow" dir="ltr"><span class="bt-number-flow-run">$1,234,567,890.50</span></span>');
    const arabic = renderToStaticMarkup(<NumberFlowLazy value={-2500} locale="ar" prefix="≈ "/>);
    expect(arabic).toMatch(/^<span class="bt-number-flow"><span class="bt-number-flow-run">≈ /);
    expect(arabic).not.toContain('dir=');
  });
  it('draws the still figure as the rolling digits draw before they run', () => {
    const host = rule('.bt-number-flow');
    for (const part of ['display: inline-block', 'direction: ltr', 'white-space: nowrap', 'line-height: 1']) expect(host).toContain(part);
    expect(host).not.toContain('tabular-nums');
    const run = rule('.bt-number-flow-run');
    expect(run).toContain('display: inline-block');
    expect(run).toContain('font-kerning: none');
    expect(run).toContain('padding-block: calc(round(nearest, calc(var(--number-flow-mask-height, 0.25em) / 2), 1px) * 2)');
    expect(css).not.toMatch(/--number-flow-mask-height\s*:/);
  });
});

describe('focus on appear', () => {
  it('focuses the element once when enabled and leaves focus alone when not', () => {
    const calls:boolean[] = [];
    const render = (enabled:boolean) => {
      let ref:((node:HTMLElement|null) => void)|undefined;
      function Probe() {ref = useMountFocus(enabled);return null;}
      renderToStaticMarkup(<Probe/>);
      return ref!;
    };
    const node = {focus:() => calls.push(true)} as unknown as HTMLElement;
    render(true)(node);
    render(false)(node);
    render(true)(null);
    expect(calls).toEqual([true]);
  });
});

describe('scroll box', () => {
  it('marks more rows past an edge with a hairline border and keeps room for the focus ring', () => {
    const box = rule('.bt-scroll-box');
    expect(box).toContain('border-block: var(--bt-border-width) solid transparent');
    expect(box).toContain('margin-inline: calc(-1 * (var(--bt-space-1) + var(--bt-space-half)))');
    expect(box).toContain('padding-inline: calc(var(--bt-space-1) + var(--bt-space-half))');
    expect(box).toContain('scrollbar-width: thin');
    expect(rule('.bt-scroll-box[data-edge-start]')).toContain('border-block-start-color: var(--bt-hairline)');
    expect(rule('.bt-scroll-box[data-edge-end]')).toContain('border-block-end-color: var(--bt-hairline)');
    expect(css).not.toMatch(/\[data-edge-[a-z]+\][^{]*\{[^}]*box-shadow/);
  });
});

describe('root list and chips line', () => {
  it('draws rows through the foundation list with no list roles unless asked', () => {
    const items = [{id:'a'}, {id:'b'}];
    const html = renderToStaticMarkup(<RootList items={items} getKey={item => item.id}>{item => <span>{item.id}</span>}</RootList>);
    expect(html).toContain('class="bt-live-list pg-list"');
    expect(html.match(/class="bt-row-motion"/g)).toHaveLength(2);
    expect(html).not.toContain('role=');
    const listed = renderToStaticMarkup(<RootList items={items} getKey={item => item.id} role="list" aria-label="Offers">{item => <span>{item.id}</span>}</RootList>);
    expect(listed).toContain('role="list" aria-label="Offers"');
  });
  it('shows the empty part only when there are no rows', () => {
    expect(renderToStaticMarkup(<RootList items={[] as {id:string}[]} getKey={item => item.id} empty={<p>None</p>}>{() => null}</RootList>)).toContain('<p>None</p>');
  });
  it('draws Clear all as a small raised neutral button', () => {
    const html = renderToStaticMarkup(<FilterChips chips={[{key:'brand', label:'Brand: Audemars Piguet Royal Oak Offshore'}]} count="1,284 watches" onRemove={() => {}} onClearAll={() => {}} labels={{activeFilters:'Active filters', clearAll:'Clear all', remove:label => `Remove filter: ${label}`}}/>);
    expect(html).toContain('pg-chonk pg-chonk-neutral pg-chonk-sm');
    expect(html).toContain('Clear all');
    expect(css).not.toContain('bt-filter-clear');
  });
});
