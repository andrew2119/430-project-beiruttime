import { beforeEach, describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({path:'/en/seller/dashboard', effects:[] as (()=>void | (()=>void))[], destination:{current:null as string|null}, push:vi.fn(), refresh:vi.fn()}));
vi.mock('react',()=>({useEffect:(effect:()=>void)=>state.effects.push(effect),useRef:()=>state.destination}));
vi.mock('next/navigation',()=>({usePathname:()=>state.path,useRouter:()=>({push:state.push,refresh:state.refresh})}));
import { useWorkspaceLocaleNavigation } from './locale-navigation';

describe('workspace language navigation',()=>{
  beforeEach(()=>{state.effects=[];state.destination.current=null;state.path='/en/seller/dashboard';vi.clearAllMocks();});
  it('uses client navigation with exact query and refreshes the shared locale after arrival',()=>{
    let listener!:(event:MouseEvent)=>void;
    const remove=vi.fn();
    vi.stubGlobal('document',{cookie:'',addEventListener:(_name:string,handler:typeof listener)=>{listener=handler;},removeEventListener:remove});
    vi.stubGlobal('window',{location:{href:'https://example.test/en/seller/dashboard?organization_id=current'}});
    class Target {closest(){return {href:'https://example.test/ar/seller/dashboard?organization_id=current',hreflang:'ar',target:'',download:''};}}
    vi.stubGlobal('Element',Target);
    useWorkspaceLocaleNavigation();
    const cleanups=state.effects.map(effect=>effect());
    const event={button:0,target:new Target(),preventDefault:vi.fn(),stopPropagation:vi.fn()} as unknown as MouseEvent;
    listener(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(state.push).toHaveBeenCalledWith('/ar/seller/dashboard?organization_id=current',{scroll:false});
    expect(state.refresh).not.toHaveBeenCalled();
    state.path='/ar/seller/dashboard';state.effects=[];
    useWorkspaceLocaleNavigation();state.effects[0]();
    expect(state.refresh).toHaveBeenCalledOnce();
    expect(state.destination.current).toBeNull();
    cleanups.forEach(cleanup=>cleanup?.());expect(remove).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
  it('leaves modified clicks and unrelated destinations alone',()=>{
    let listener!:(event:MouseEvent)=>void;
    vi.stubGlobal('document',{addEventListener:(_name:string,handler:typeof listener)=>{listener=handler;},removeEventListener:vi.fn()});
    vi.stubGlobal('window',{location:{href:'https://example.test/en/seller/dashboard'}});
    class Target {closest(){return {href:'https://example.test/ar/inbox',hreflang:'ar',target:'',download:''};}}
    vi.stubGlobal('Element',Target);
    useWorkspaceLocaleNavigation();const cleanups=state.effects.map(effect=>effect());
    const event={button:0,target:new Target(),preventDefault:vi.fn(),stopPropagation:vi.fn()} as unknown as MouseEvent;
    listener(event);listener({...event,ctrlKey:true} as MouseEvent);
    expect(event.preventDefault).not.toHaveBeenCalled();expect(state.push).not.toHaveBeenCalled();
    cleanups.forEach(cleanup=>cleanup?.());vi.unstubAllGlobals();
  });
});
