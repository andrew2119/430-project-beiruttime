import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ComponentProps, type MouseEvent, type KeyboardEvent, type PointerEvent, type FocusEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { registrations } from '../registry.generated';
import { NavigationIcon, PendingNavigationIcon, navigationIcons, type NavigationDestination } from '../shell/navigation-icon';
import { ThemeSwitch } from '../shell/theme-switch';

const state = vi.hoisted(() => ({theme:'light' as 'light'|'dark', apply:vi.fn(), transition:vi.fn(), click:undefined as ((detail:number)=>void)|undefined, choose:undefined as ((value:string)=>void)|undefined, key:undefined as (()=>void)|undefined, pointer:undefined as (()=>void)|undefined, focus:undefined as (()=>void)|undefined, target:{dataset:{} as Record<string,string>,matches:():boolean=>true}, pending:false}));
vi.mock('next/link', () => ({useLinkStatus:() => ({pending:state.pending})}));
vi.mock('@/shell/theme-provider', () => ({useTheme:() => ({theme:state.theme, applyTheme:state.apply})}));
vi.mock('@/lib/theme-request', () => ({requestTheme:(theme:string,apply:(theme:string)=>void,animate:boolean) => {state.transition(theme,animate);apply(theme);}}));
vi.mock('@beirut-time/ui/foundation', async () => {
  const {createElement:element}=await import('react');
  return {Button:({children,variant,size,onClick,onKeyDown,onPointerDown,onFocus,...props}:ComponentProps<'button'> & {variant?:string;size?:string}) => {
    void variant;void size;
    state.click=detail => onClick?.({detail} as MouseEvent<HTMLButtonElement>);
    state.key=onKeyDown && (()=>onKeyDown({currentTarget:state.target} as unknown as KeyboardEvent<HTMLButtonElement>));
    state.pointer=onPointerDown && (()=>onPointerDown({currentTarget:state.target} as unknown as PointerEvent<HTMLButtonElement>));
    state.focus=onFocus && (()=>onFocus({currentTarget:state.target} as unknown as FocusEvent<HTMLButtonElement>));
    return element('button',props,children);
  }, Segmented:({label,value,options,onValueChange,className}:{label:string;value:string|null;options:readonly {value:string;label:unknown;'aria-label'?:string}[];onValueChange?:(value:string)=>void;className?:string}) => {
    state.choose=next => onValueChange?.(next);
    return element('div',{role:'radiogroup','aria-label':label,className},options.map(option => element('button',{key:option.value,type:'button',role:'radio','aria-checked':option.value === value,'aria-label':option['aria-label']},option.label as never)));
  }};
});
beforeEach(() => {vi.clearAllMocks();state.theme='light';state.pending=false;state.click=undefined;state.choose=undefined;state.key=undefined;state.pointer=undefined;state.focus=undefined;state.target.dataset={};state.target.matches=()=>true;});

describe('navigation motion uses marketplace destinations without moving labels', () => {
  it('covers every registered navigation destination and no unrelated destination', () => {
    const ids=registrations.flatMap(registration => registration.navigation ?? []).map(entry => entry.id);
    expect(Object.keys(navigationIcons).sort()).toEqual([...new Set(ids)].sort());
  });
  it('renders every glyph as decorative and static by default, including active/pending states', () => {
    for (const id of Object.keys(navigationIcons) as NavigationDestination[]) {
      const markup=renderToStaticMarkup(createElement(NavigationIcon,{id,active:true,pending:true}));
      expect(markup).toContain('class="bt-nav-icon"');
      expect(markup).toContain('aria-hidden="true"');
      expect(markup).toMatch(/class="[^"]*\bbt-nav-glyph\b[^"]*"/);
      expect(markup).toContain('data-active=""');
      expect(markup).toContain('data-pending=""');
      expect(markup).not.toContain('data-bt-animate');
    }
  });
  it('only enables explicitly opted-in pointer arrivals, never keyboard motion', () => {
    const pointer=renderToStaticMarkup(createElement(NavigationIcon,{id:'seller-auctions',active:true,input:'pointer',animateArrival:true}));
    expect(pointer).toContain('data-bt-animate="pointer"');
    expect(pointer).toContain('data-motion="strike"');
    const keyboard=renderToStaticMarkup(createElement(NavigationIcon,{id:'seller-auctions',active:true,input:'keyboard',animateArrival:true}));
    expect(keyboard).toContain('data-bt-motion-input="keyboard"');
    expect(keyboard).not.toContain('data-bt-animate');
  });
  it('shares pending and busy states without adding a timer or a changing box', () => {
    state.pending=true;
    expect(renderToStaticMarkup(createElement(PendingNavigationIcon,{id:'watches'}))).toContain('data-pending=""');
    expect(renderToStaticMarkup(createElement(NavigationIcon,{id:'watches',busy:true}))).toContain('data-pending=""');
  });
});

describe('new translated theme switch', () => {
  it('is the shared light and dark toggle with translated option names and decorative glyphs, not a second preference store', () => {
    const markup=renderToStaticMarkup(createElement(ThemeSwitch,{label:'Theme',lightLabel:'Light theme',darkLabel:'المظهر الداكن'}));
    expect(markup).toContain('role="radiogroup"');
    expect(markup).toContain('aria-label="Theme"');
    expect(markup).toContain('class="bt-theme-switch"');
    expect(markup).toMatch(/aria-checked="true" aria-label="Light theme"/);
    expect(markup).toMatch(/aria-checked="false" aria-label="المظهر الداكن"/);
    expect(markup).toContain('aria-hidden="true"');
    expect(markup).toContain('bt-theme-switch-glyph');
    state.theme='dark';
    expect(renderToStaticMarkup(createElement(ThemeSwitch,{label:'Theme',lightLabel:'Light theme',darkLabel:'Dark theme'}))).toMatch(/aria-checked="true" aria-label="Dark theme"/);
  });
  it('names the group from its two options when no group label is given', () => {
    expect(renderToStaticMarkup(createElement(ThemeSwitch,{lightLabel:'Light theme',darkLabel:'Dark theme'}))).toContain('aria-label="Light theme, Dark theme"');
  });
  it('gives keyboard and pointer the same motion: no input mark and no handler that picks one', () => {
    const markup=renderToStaticMarkup(createElement(ThemeSwitch,{label:'Theme',lightLabel:'Light theme',darkLabel:'Dark theme'}));
    expect(markup).not.toContain('data-bt-motion-input');
    expect(state.key).toBeUndefined();
    expect(state.pointer).toBeUndefined();
    expect(state.focus).toBeUndefined();
  });
  it('every choice crossfades, rapid choices follow the desired state, not a stale render, and the current theme asks for nothing', () => {
    renderToStaticMarkup(createElement(ThemeSwitch,{label:'Theme',lightLabel:'Light theme',darkLabel:'Dark theme'}));
    state.choose?.('light');
    expect(state.transition).not.toHaveBeenCalled();
    state.choose?.('dark');
    state.choose?.('light');
    expect(state.transition.mock.calls).toEqual([['dark',true],['light',true]]);
    expect(state.apply.mock.calls).toEqual([['dark'],['light']]);
  });
});
