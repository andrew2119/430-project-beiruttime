import { afterEach, expect, it, vi } from 'vitest';
import { focusRouteHeading } from '../shell/foundation/shell';
vi.mock('@/features/identity/session',()=>({useSession:()=>null,useSessionState:()=>'signed-out',refreshSession:vi.fn(),signOut:vi.fn()}));
vi.mock('next/dynamic',()=>({default:()=>()=>null}));
afterEach(()=>vi.unstubAllGlobals());

/** A content frame whose page streams in: `show` adds a node and reports the change. */
function page(hash:string) {
  let draw = ()=>{}, change:(()=>void)|undefined;
  const body = {}, nodes = new Map<string,object>(), listening = new Map<string,(event:object)=>void>();
  const marks = new Set<string>();
  const documentElement = {setAttribute:(name:string)=>{marks.add(name);},removeAttribute:(name:string)=>{marks.delete(name);},hasAttribute:(name:string)=>marks.has(name)};
  const document = {activeElement:body as unknown,body,documentElement,getElementById:(id:string)=>nodes.get(id) ?? null,
    addEventListener:(event:string,run:(event:object)=>void)=>{listening.set(event,run);},removeEventListener:(event:string)=>{listening.delete(event);}};
  /** Focus moves as in a browser: the move is announced with what had focus before. */
  const move = (to:object)=>{const from = document.activeElement;document.activeElement = to;listening.get('focusin')?.({type:'focusin',target:to,relatedTarget:from === body ? null : from});};
  const node = (tag:string)=>{
    const made = {tabIndex:0,hasAttribute:()=>false,matches:(list:string)=>list.split(',').includes(tag),querySelector:()=>null,getBoundingClientRect:():{top:number;bottom:number}=>({top:made.at-main.scrollTop,bottom:made.at-main.scrollTop+40}),at:900,focus:vi.fn(),scrollIntoView:vi.fn()};
    made.focus.mockImplementation(()=>{move(made);});
    return made;
  };
  const main = {ownerDocument:document,getBoundingClientRect:()=>({top:0,bottom:600}),scrollTop:0,scrollTo:vi.fn(),contains:()=>true,focus:vi.fn(),querySelector:()=>nodes.get('h1') ?? null};
  main.focus.mockImplementation(()=>{move(main);});
  vi.stubGlobal('MutationObserver',class {constructor(run:()=>void) {change = run;} observe() {} disconnect() {change = undefined;}});
  const view = {location:{hash},requestAnimationFrame:(run:()=>void)=>{draw = run;return 1;},cancelAnimationFrame:()=>{}};
  const show = (id:string,tag='h2',at=900)=>{const made = node(tag);made.at = at;nodes.set(id,made);change?.();return made;};
  const act = (type:string,target:object=body,relatedTarget:object|null=null)=>listening.get(type)?.({type,target,relatedTarget});
  return {main,view,document,show,act,move,listening,open:()=>{focusRouteHeading(main as unknown as HTMLElement,view as unknown as Window);draw();}};
}

it('opens a linked section that is already on the page',()=>{
  const at = page('#help-fees'), heading = at.show('h1','h1'), section = at.show('help-fees');
  at.open();
  expect(section.scrollIntoView).toHaveBeenCalledOnce();
  expect(at.document.activeElement).toBe(section);
  expect(heading.focus).not.toHaveBeenCalled();
});
it('announces the page, then opens a linked section that loads later',()=>{
  const at = page('#possession'), heading = at.show('h1','h1');
  at.open();
  expect(at.document.activeElement).toBe(heading);
  const section = at.show('possession');
  expect(section.scrollIntoView).toHaveBeenCalledOnce();
  expect(at.document.activeElement).toBe(section);
});
it('leaves a reader who scrolled where they are when the section loads',()=>{
  const at = page('#possession'), heading = at.show('h1','h1');
  at.open();
  at.main.scrollTop = 200;
  const section = at.show('possession');
  expect(section.scrollIntoView).not.toHaveBeenCalled();
  expect(at.document.activeElement).toBe(heading);
  // A section that places itself reads this mark, also when the scroll event has not arrived yet.
  expect(at.document.documentElement.hasAttribute('data-reader-moved')).toBe(true);
});
it('opens a late section the router has already scrolled into view',()=>{
  const at = page('#possession');
  at.open();
  at.main.scrollTop = 880;
  const section = at.show('possession','h2',900);
  expect(section.scrollIntoView).toHaveBeenCalledOnce();
  expect(at.document.activeElement).toBe(section);
  expect(at.document.documentElement.hasAttribute('data-reader-moved')).toBe(false);
});
it.each(['','#possession'])('never takes focus the reader moved while the page "%s" loads',hash=>{
  const at = page(hash);
  at.open();
  expect(at.document.activeElement).toBe(at.main);
  const chosen = {};
  at.document.activeElement = chosen;
  const heading = at.show('h1','h1'), section = at.show('possession');
  expect(heading.focus).not.toHaveBeenCalled();
  expect(section.focus).not.toHaveBeenCalled();
  expect(at.document.activeElement).toBe(chosen);
});
it.each(['keydown','pointerdown','click','touchstart','wheel'])('stops waiting for the section once the reader acts with %s',event=>{
  const at = page('#possession');
  at.open();
  at.act(event);
  at.document.activeElement = at.document.body;
  const heading = at.show('h1','h1'), section = at.show('possession');
  expect(heading.focus).not.toHaveBeenCalled();
  expect(section.scrollIntoView).not.toHaveBeenCalled();
});
it('stops waiting once the reader drags the page away, even back to the top',()=>{
  const at = page('#possession');
  at.open();
  at.main.scrollTop = 200;
  at.act('scroll',at.main);
  at.main.scrollTop = 0;
  at.act('scroll',at.main);
  const section = at.show('possession');
  expect(section.scrollIntoView).not.toHaveBeenCalled();
});
it('stops waiting once focus moves to something else, even if it returns to the page',()=>{
  const at = page('#possession');
  at.open();
  at.act('focusin',{});
  at.document.activeElement = at.document.body;
  const section = at.show('possession');
  expect(section.scrollIntoView).not.toHaveBeenCalled();
});
it('keeps waiting while the frame positions itself and focuses the heading it holds',()=>{
  const at = page('#possession');
  at.open();
  at.act('scroll',at.main);
  at.act('focusin',at.main);
  const heading = at.show('h1','h1');
  at.act('focusin',heading);
  const section = at.show('possession');
  expect(section.scrollIntoView).toHaveBeenCalledOnce();
});
it('stops waiting once the reader moves focus from the held heading to the page',()=>{
  const at = page('#possession');
  at.open();
  at.show('h1','h1');
  at.move(at.main);
  const section = at.show('possession');
  expect(section.scrollIntoView).not.toHaveBeenCalled();
  expect(at.document.activeElement).toBe(at.main);
});
it('places nothing while the address names another fragment, and opens the section once it is back',()=>{
  const at = page('#possession');
  at.open();
  at.view.location.hash = '#main-content';
  const section = at.show('possession');
  expect(section.scrollIntoView).not.toHaveBeenCalled();
  at.view.location.hash = '#possession';
  at.show('later');
  expect(section.scrollIntoView).toHaveBeenCalledOnce();
});
it('stops waiting once the reader scrolls something beside the page',()=>{
  const at = page('#possession');
  at.open();
  at.act('scroll',{});
  const section = at.show('possession');
  expect(section.scrollIntoView).not.toHaveBeenCalled();
});
it('records that the reader acted, for a section that places itself, until the next arrival',()=>{
  const at = page('#change-password');
  at.open();
  expect(at.document.documentElement.hasAttribute('data-reader-moved')).toBe(false);
  at.act('keydown');
  expect(at.document.documentElement.hasAttribute('data-reader-moved')).toBe(true);
  at.open();
  expect(at.document.documentElement.hasAttribute('data-reader-moved')).toBe(false);
});
it('never jumps again once the section has opened',()=>{
  const at = page('#possession');
  at.open();
  const section = at.show('possession'), chosen = {};
  at.document.activeElement = chosen;
  at.show('later');
  expect(section.scrollIntoView).toHaveBeenCalledOnce();
  expect(at.document.activeElement).toBe(chosen);
});
it('keeps the main heading focused for a section that has no heading',()=>{
  const at = page('#change-password'), heading = at.show('h1','h1'), section = at.show('change-password','div');
  at.open();
  expect(section.scrollIntoView).toHaveBeenCalledOnce();
  expect(section.focus).not.toHaveBeenCalled();
  expect(at.document.activeElement).toBe(heading);
});
it('focuses a late main heading on a page opened without a section',()=>{
  const at = page('');
  at.open();
  const heading = at.show('h1','h1');
  expect(at.document.activeElement).toBe(heading);
});
