import { describe, expect, it, vi } from 'vitest';
import { Children, isValidElement, type ReactElement } from 'react';
import { Button } from '../../packages/ui/src/foundation/button';
import { Popover, PopoverContent } from '../../packages/ui/src/foundation/popover';

const surface = vi.hoisted(()=>({state:{open:true,input:'pointer',contentId:'popup-content',triggerId:'popup-trigger',change:()=>{},mark:()=>{}}}));
vi.mock('../../packages/ui/src/foundation/use-popup-frame',()=>({usePopupFrame:()=>({state:surface.state,present:true,attach:()=>{},gap:8,focus:{capture:()=>{},restore:()=>{},reveal:()=>{}}})}));
vi.mock('../../packages/ui/src/foundation/direction',async original=>({...await original<object>(),useDirection:()=>({dir:'ltr',lang:'en'})}));
vi.mock('../../packages/ui/src/foundation/surface-context',async original=>({...await original<object>(),useSurface:()=>surface.state}));

type View = ReactElement<Record<string,unknown>>;
const elements = (view:unknown):View[] => {if (!isValidElement(view)) return [];const node = view as View;return [node,...Children.toArray(node.props.children as never).flatMap(elements)];};
/** The headless popover part an element draws, by the name the headless library gives it. */
const part = (node:View) => {const type = node.type as unknown as {displayName?:string;name?:string;render?:{displayName?:string;name?:string}};return type.displayName ?? type.render?.displayName ?? type.render?.name ?? type.name;};

describe('the popover panel',()=>{
  it('holds only what the caller puts in it: no header, no close X, and the panel lays its parts out freely',()=>{
    const body = <p>Body</p>;
    const view = PopoverContent({label:'Delivery',children:body});
    const panel = elements(view).find(node=>part(node) === 'PopoverContent')!;
    expect(panel).toBeDefined();
    expect(panel.props['aria-label']).toBe('Delivery');
    expect(panel.props['data-free']).toBe('');
    expect(Children.toArray(panel.props.children as never)).toHaveLength(1);
    expect(elements(view).some(node=>node.type === 'header')).toBe(false);
    expect(elements(view).some(node=>node.type === Button)).toBe(false);
    expect(elements(view).some(node=>part(node) === 'PopoverClose')).toBe(false);
  });
  it('closes through the popover root, which hands every open change to the surface state',()=>{
    const provider = Popover({open:true,onOpenChange:()=>{},children:'Body'}) as View;
    const root = elements(provider).find(node=>typeof node.type === 'function' && node !== provider)!;
    expect(root).toBeDefined();
    const primitive = (root.type as (props:Record<string,unknown>)=>View)(root.props);
    expect(part(primitive)).toBe('Popover');
    expect(primitive.props.open).toBe(true);
    expect(primitive.props.onOpenChange).toBe(surface.state.change);
  });
});
