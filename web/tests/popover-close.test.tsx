import { describe, expect, it, vi } from 'vitest';
import { Children, isValidElement, type ReactElement } from 'react';
import { X } from 'lucide-react';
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

describe('the popover close X',()=>{
  it('sits under the popover close part with asChild, so it is the allowed flat close and the close part closes the popover',()=>{
    const view = PopoverContent({label:'Delivery',closeLabel:'Close delivery',children:'Body'});
    const header = elements(view).find(node=>node.type === 'header')!;
    expect(header).toBeDefined();
    const close = elements(header).find(node=>part(node) === 'PopoverClose')!;
    expect(close).toBeDefined();
    expect(close.props.asChild).toBe(true);
    const parts = Children.toArray(close.props.children as never) as View[];
    expect(parts).toHaveLength(1);
    const [button] = parts;
    expect(button.type).toBe(Button);
    expect(button.props).toMatchObject({variant:'ghost',size:'icon','aria-label':'Close delivery'});
    expect(button.props.onClick).toBeUndefined();
    const icon = Children.toArray(button.props.children as never) as View[];
    expect(icon).toHaveLength(1);
    expect(icon[0].type).toBe(X);
    expect(icon[0].props['aria-hidden']).toBe('true');
    expect(elements(view).filter(node=>node.type === Button)).toEqual([button]);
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
