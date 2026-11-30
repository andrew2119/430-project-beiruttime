import { createElement, Fragment, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import SearchView from '../../../../web/features/discovery/search-view';
import en from '../../../../web/features/discovery/en.json';

const harness=vi.hoisted(()=>({
  params:new URLSearchParams(),pathname:'/en/search',position:0,values:[] as unknown[],
  inputs:{} as Record<string,{value:string;onChange:(event:{target:{value:string}})=>void}>,
  links:{} as Record<string,string>,
  buttons:{} as Record<string,()=>void>,
  page:{items:[],next_cursor:null} as unknown,
  refetch:vi.fn(),
}));
vi.mock('react',async original=>({...await original<typeof import('react')>(),
  useState:(initial:unknown)=>{
    const index=harness.position++;
    if(!(index in harness.values))harness.values[index]=typeof initial==='function'?initial():initial;
    return [harness.values[index],(next:unknown)=>{harness.values[index]=typeof next==='function'?next(harness.values[index]):next;}];
  },
}));
vi.mock('../../../../web/node_modules/next/navigation',()=>({useSearchParams:()=>harness.params,usePathname:()=>harness.pathname,useRouter:()=>({push:(href:string)=>{harness.params=new URL(href,'https://example.test').searchParams;}})}));
vi.mock('@tanstack/react-query',()=>({useQueryClient:()=>({prefetchQuery:vi.fn()}),useQuery:()=>({data:harness.page,isPending:false,isError:false,refetch:harness.refetch})}));
vi.mock('../../../../web/registry-loader',()=>({hasRoute:()=>false}));
vi.mock('../../../../web/features/discovery/compare',()=>({Comparison:()=>null,toggleComparison:vi.fn()}));
vi.mock('../../../../web/features/discovery/photo',()=>({PublicPhoto:()=>null}));
vi.mock('../../../../web/shell/page-header',()=>({
  PageLayout:({children}:{children:ReactNode})=>children,
  PageHeader:({tools}:{tools:ReactNode})=>tools,
}));
vi.mock('../../../../web/node_modules/@beirut-time/ui',()=>({
  Input:(props:{name:string;value:string;onChange:(event:{target:{value:string}})=>void})=>{harness.inputs[props.name]=props;return null;},
  ButtonLink:({href,children}:{href:string;children:string})=>{harness.links[children]=href;return null;},
  Button:({children,onClick}:{children:string;onClick?:()=>void})=>{if(onClick)harness.buttons[children]=onClick;return createElement('button',null,children);},
  AnimatedList:({items,children,getKey}:{items:unknown[];children:(item:unknown)=>ReactNode;getKey:(item:unknown)=>string})=>
    items.map(item=>createElement(Fragment,{key:getKey(item)},children(item))),
  Select:()=>null,Label:()=>null,State:()=>null,
  Skeleton:()=>null,StatusBadge:({children}:{children:ReactNode})=>children,BidiReference:()=>null,Checkbox:()=>null,
}));
function render(){harness.position=0;return renderToStaticMarkup(createElement(SearchView));}
function edit(name:string,value:string){harness.inputs[name].onChange({target:{value}});render();}

describe('search draft navigation',()=>{
  it('retains unsent fields across next, first and locale changes and resets on changed criteria',()=>{
    harness.values=[];harness.params=new URLSearchParams('brand=Applied');
    render();
    edit('q','ساعة Watch ⌚');edit('brand','Unsent');edit('min_price','١٢٥٠٫٥٠');
    for(const cursor of ['next-page','']){
      harness.params=new URLSearchParams({brand:'Applied',cursor});render();
      expect(harness.inputs.q.value).toBe('ساعة Watch ⌚');
      expect(harness.inputs.brand.value).toBe('Unsent');
      expect(harness.inputs.min_price.value).toBe('١٢٥٠٫٥٠');
    }
    harness.pathname='/ar/search';render();
    expect(harness.inputs.min_price.value).toBe('١٢٥٠٫٥٠');
    harness.params=new URLSearchParams('brand=Changed');render();render();
    expect(harness.inputs.brand.value).toBe('Changed');
    expect(harness.inputs.q.value).toBe('');
    expect(harness.inputs.min_price.value).toBe('');
  });

  it('shows verified and unavailable watches and retries the current page',()=>{
    const watch={brand:'Sample',model:'Model',location:'Beirut',sale_mode:'fixed',price:null,thumbnail:null};
    harness.values=[];
    harness.pathname='/en/search';
    harness.params=new URLSearchParams('brand=Sample&cursor=current-page');
    harness.page={partial:true,total:null,next_cursor:'next-page',items:[
      {...watch,id:'verified',title:'Verified watch',sale_state:'available'},
      {...watch,id:'uncertain',title:'Uncertain watch',sale_state:'unavailable'},
    ]};
    const html=render();
    expect(html).toContain('Verified watch');
    expect(html).toContain('Uncertain watch');
    expect(html).toContain(en.partialResults);
    expect(html).toContain(en.saleUnavailable);
    expect(html).toContain(en.totalUnavailable);
    expect(harness.links[en.next]).toContain('cursor=next-page');
    harness.buttons[en.retry]();
    expect(harness.refetch).toHaveBeenCalledOnce();
    expect(harness.params.get('cursor')).toBe('current-page');
    harness.page={items:[],next_cursor:null};
  });
});
