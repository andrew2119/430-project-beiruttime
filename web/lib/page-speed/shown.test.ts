import { afterEach, describe, expect, it, vi } from 'vitest';
import { markArrived, onBackOnScreen, onShown, resetShown, showPage, shownPage } from './shown';

class Root {attrs = new Map<string,string>();setAttribute(name:string,value:string) {this.attrs.set(name,value);}removeAttribute(name:string) {this.attrs.delete(name);}}
class Doc extends EventTarget {hidden = false;documentElement = new Root();location = {pathname:'/en/watches',search:'?brand=Seiko'};}
const as = (doc:Doc)=>doc as unknown as Document;
afterEach(()=>{resetShown();vi.restoreAllMocks();});

describe('the page on screen and its arrival marker',()=>{
  it('a new address starts unarrived, and the same address again changes nothing',()=>{
    const doc = new Doc(), told = vi.fn();onShown(told);
    const first = showPage(as(doc),10);expect(first).toEqual({address:'/en/watches?brand=Seiko',since:10,arrived:null});
    expect(showPage(as(doc),20)).toBe(first);expect(told).toHaveBeenCalledOnce();
  });
  it('marks the root when the answer arrives, and clears it when another page shows',()=>{
    const doc = new Doc(), mark = vi.spyOn(performance,'mark');showPage(as(doc));
    markArrived('search',as(doc));expect(doc.documentElement.attrs.get('data-bt-arrived')).toBe('search');expect(shownPage()?.arrived).toBe('search');
    expect(mark).toHaveBeenCalledWith('bt-arrived:search',{detail:{address:'/en/watches?brand=Seiko'}});
    markArrived('search',as(doc));expect(mark).toHaveBeenCalledOnce();
    doc.location = {pathname:'/en/watches/seiko-5',search:''};showPage(as(doc));
    expect(doc.documentElement.attrs.has('data-bt-arrived')).toBe(false);expect(shownPage()?.arrived).toBeNull();
  });
  it('an answer that attaches before the page reports itself still marks the new page',()=>{
    const doc = new Doc();showPage(as(doc));markArrived('search',as(doc));
    doc.location = {pathname:'/en/watches/seiko-5',search:''};markArrived('watch',as(doc));
    expect(shownPage()).toMatchObject({address:'/en/watches/seiko-5',arrived:'watch'});
    showPage(as(doc));expect(shownPage()?.arrived).toBe('watch');expect(doc.documentElement.attrs.get('data-bt-arrived')).toBe('watch');
  });
  it('runs only when the tab comes back after being hidden',()=>{
    const doc = new Doc(), run = vi.fn(), stop = onBackOnScreen(run,as(doc));
    doc.dispatchEvent(new Event('visibilitychange'));expect(run).not.toHaveBeenCalled();
    doc.hidden = true;doc.dispatchEvent(new Event('visibilitychange'));doc.hidden = false;doc.dispatchEvent(new Event('visibilitychange'));expect(run).toHaveBeenCalledOnce();
    stop();doc.hidden = true;doc.dispatchEvent(new Event('visibilitychange'));doc.hidden = false;doc.dispatchEvent(new Event('visibilitychange'));expect(run).toHaveBeenCalledOnce();
  });
});
