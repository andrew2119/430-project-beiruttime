import { describe, expect, it } from 'vitest';
import { FIRST_AREA, GLANCE_AREA, GLANCE_LINKS, areaRank, byArea, inGlanceArea } from './areas';

/** A link that knows only which kind of warm area holds it. */
const link = (name:string,area:'first'|'plain'|null)=>({name,closest:(selector:string)=>selector === FIRST_AREA ? (area === 'first' ? {} : null) : selector === GLANCE_AREA ? (area ? {} : null) : null}) as unknown as Element & {name:string};

describe('warm areas',()=>{
  it('names the areas and their links with one marker',()=>{
    expect(GLANCE_LINKS).toBe('[data-bt-glance] a[href]');expect(FIRST_AREA).toBe('[data-bt-glance="first"]');
  });
  it('knows whether a link sits in a warm area, and which rank it has',()=>{
    expect(inGlanceArea(link('a','plain'))).toBe(true);expect(inGlanceArea(link('b',null))).toBe(false);
    expect(areaRank(link('c','first'))).toBe(0);expect(areaRank(link('d','plain'))).toBe(1);
  });
  it('orders first areas first and keeps page order inside a rank',()=>{
    const ordered = byArea([link('one','plain'),link('two','first'),link('three','plain'),link('four','first')]) as (Element & {name:string})[];
    expect(ordered.map(entry=>entry.name)).toEqual(['two','four','one','three']);
  });
});
