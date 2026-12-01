import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { formatMoney } from '@beirut-time/ui/foundation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Configuration } from '@contracts/contracts-catalog/options';
import type { Session } from '@contracts/contracts-identity/accounts';
const state=vi.hoisted(()=>({
  session:null as Session|null,
  status:'signed-out',
  locale:'en' as 'en'|'ar',
  data:{} as Record<string,unknown>,
  brands:[] as unknown[],
  reads:vi.fn(),refresh:vi.fn(),officialError:false,
}));
vi.mock('@/features/identity/session',()=>({
  useSession:()=>state.session,useSessionState:()=>state.status,
  refreshSession:state.refresh,signInHref:()=>'/en/account?next=%2Fcustomize',
}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/registry-loader',()=>({hasRoute:()=>false}));
vi.mock('./watch-stage',()=>({default:({appearance,engraving,back}:{appearance:object;engraving?:string;back?:boolean})=>createElement('div',{'data-stage':JSON.stringify(appearance),'data-engraving':engraving??'','data-back':String(!!back)})}));
vi.mock('@/features/movement-option/view',()=>({default:({brandId}:{brandId:string})=>createElement('section',{'data-movement-brand':brandId})}));
vi.mock('./configuration-review',()=>({default:({id,revision}:{id:string;revision:number})=>createElement('section',{'data-configuration':id,'data-configuration-revision':revision})}));
vi.mock('@tanstack/react-query',()=>({
  useQueryClient:()=>({setQueryData:vi.fn(),invalidateQueries:vi.fn()}),
  useInfiniteQuery:()=>({data:{pages:[{items:state.brands}]},isSuccess:true,hasNextPage:false}),
  useQuery:({queryKey}:{queryKey:unknown[]})=>{
    state.reads(queryKey);
    return {data:state.data[String(queryKey[1])],error:null,isLoading:false,isError:queryKey[1]==='official'&&state.officialError};
  },
}));
import BrandOptions, { errorCopy, OptionDetails } from './view';
import { ApiError } from '@/lib/api/client';
import ar from './ar.json';
import en from './en.json';
import { LISTS } from './lists';

const definition={component:'case' as const,label:{en:'Sample midnight',ar:'نموذج ليلي'},
  base_models:['atelier-38'],calibers:['manual-01'],available:true,
  details:{color:{en:'Blue',ar:'أزرق'},finish:{en:'Brushed',ar:'مصقول'},coating:null,swatch:'#204060'}};
const saved:Configuration={
  id:'50000000-0000-4000-8000-000000000001',brand_id:'20000000-0000-4000-8000-000000000001',
  base_model:'atelier-38',caliber:'manual-01',revision:5,state:'saved_not_submitted',feasibility:'not_assessed',
  reference_ids:[],updated_at:'2026-11-04T10:00:00Z',
  selections:[{kind:'color',component:'case',option_id:'60000000-0000-4000-8000-000000000001',
    option_revision:2,reference_ids:[],definition,current:true}],
};
const engravingBrand='20000000-0000-4000-8000-000000000002';
function render(initial:Parameters<typeof BrandOptions>[0]={}) {
  return renderToStaticMarkup(createElement(BrandOptions,initial));
}
function signIn() {
  state.status='authenticated';
  state.session={access_fingerprint:'current-buyer',access_token:'synthetic-test-token'} as Session;
}
describe('canonical option view state without effect mirrors',()=>{
  beforeEach(()=>{
    state.session=null;state.status='signed-out';state.locale='en';state.data={};state.brands=[];state.reads.mockClear();state.refresh.mockClear();
    state.data.catalog={brand:{organization_id:saved.brand_id,name:{en:'Sample Atelier',ar:'مشغل نموذجي'},sample:true},
      items:[{...definition,kind:'color',id:saved.selections[0].option_id,revision:2}]};
  });
  it('derives restoration directly from the SDK without another restoration flight',()=>{
    state.status='restoring';
    const html=render({initialBrand:saved.brand_id});
    expect(html).toContain(en.loadingSaved);expect(html).not.toContain(en.signInBody);
    expect(state.refresh).not.toHaveBeenCalled();
  });
  it('derives unavailable and retry state without rendering a false signed-out result',()=>{
    state.status='unavailable';
    const html=render({initialBrand:saved.brand_id});
    expect(html).toContain(en.identityUnavailable);expect(html).toContain(en.retry);
    expect(html).not.toContain(en.signInBody);
  });
  it('shows the sign-in link only after the SDK acknowledges signed-out state',()=>{
    const html=render({initialBrand:saved.brand_id});
    expect(html).toContain('/en/account?next=%2Fcustomize');
    expect(html).toContain(en.signInBody);
  });
  it('explains personalizing with a preview and no disabled controls when no brand offers it',()=>{
    state.data.official=[];
    const html=render();
    expect(html).toContain(en.emptyTitle);expect(html).toContain(LISTS.en.parts.crystal);expect(html).toContain(LISTS.en.parts.crown);
    expect(html).toContain('/en/watches');expect(html).toContain('data-stage="{}"');
    expect(html).not.toContain('disabled');expect(html).not.toContain(en.save);
  });
  it('shows the listed price change of a saved choice and paints that part of the preview',()=>{
    signIn();
    state.data.configuration={...saved,selections:[{...saved.selections[0],
      definition:{...definition,details:{...definition.details,price_change_usd_minor:25000}}}]};
    const html=render({initialConfiguration:saved.id});
    expect(html).toContain(en.priceChange);expect(html).toContain('+250.00 USD');
    expect(html).toContain('#204060');
  });
  it('offers no private request review for two saved choices of one kind',()=>{
    signIn();
    state.data.configuration={...saved,selections:[saved.selections[0],{...saved.selections[0],component:'crown',
      definition:{...definition,component:'crown'}}]};
    const html=render({initialConfiguration:saved.id});
    expect(html).toContain(`data-movement-brand="${saved.brand_id}"`);
    expect(html).not.toContain('data-configuration=');
  });
  it('renders an acknowledged private snapshot immediately without waiting for an effect',()=>{
    signIn();state.data.configuration=saved;
    const html=render({initialConfiguration:saved.id});
    expect(html).toContain(en.savedNote);expect(html).toContain('Sample midnight');
    expect(html).not.toContain(en.summaryEmpty);
    expect(html).toContain('atelier-38');expect(html).toContain('manual-01');
    expect(html).toContain(`data-movement-brand="${saved.brand_id}"`);
    expect(html).toContain(`data-configuration="${saved.id}"`);
    expect(html).toContain('data-configuration-revision="5"');
  });
  it('uses canonical brand bindings rather than stale URL conveniences for catalog reads',()=>{
    signIn();state.data.configuration=saved;
    render({initialConfiguration:saved.id,initialBrand:'stale-brand',initialBase:'stale-base',initialCaliber:'stale-caliber'});
    expect(state.reads).toHaveBeenCalledWith(['brand-options','catalog',saved.brand_id]);
    expect(state.reads).not.toHaveBeenCalledWith(['brand-options','catalog','stale-brand']);
  });
  it('does not expose a cached snapshot when the SDK has no current private owner',()=>{
    state.data.configuration=saved;
    const html=render({initialConfiguration:saved.id});
    expect(html).toContain(en.summaryEmpty);expect(html).not.toContain(en.savedNote);
  });
  it('opens on the full configurator and shows an engraving-only brand as one line',()=>{
    signIn();
    state.brands=[{organization_id:saved.brand_id,name:{en:'Sample Atelier',ar:'مشغل نموذجي'},sample:true,option_kinds:['color']},
      {organization_id:engravingBrand,name:{en:'Engraving House',ar:'دار النقش'},sample:false,option_kinds:['engraving']}];
    const html=render();
    expect(state.reads).toHaveBeenCalledWith(['brand-options','catalog',saved.brand_id]);
    expect(html).toContain('Engraving House');expect(html).toContain(en.engravingLine);expect(html).toContain(en.engravingOpen);
  });
  it('keeps the brand choice open while the catalog does not say which kinds a brand offers',()=>{
    signIn();
    state.brands=[{organization_id:saved.brand_id,name:{en:'Sample Atelier',ar:'مشغل نموذجي'},sample:true},
      {organization_id:engravingBrand,name:{en:'Engraving House',ar:'دار النقش'},sample:false}];
    const html=render();
    expect(state.reads).not.toHaveBeenCalledWith(['brand-options','catalog',saved.brand_id]);
    expect(html).not.toContain(en.engravingLine);
  });
  it('offers an engraving-only brand a case-back text box with no parts, price or private request',()=>{
    signIn();
    state.data.catalog={brand:{organization_id:engravingBrand,name:{en:'Engraving House',ar:'دار النقش'},sample:false},
      items:[{kind:'engraving',id:'60000000-0000-4000-8000-000000000009',revision:1,component:'case',label:{en:'Engraving',ar:'نقش'},
        base_models:['house-watch'],calibers:['as-fitted'],available:true,details:{position:'case_back',max_lines:3,max_line_length:24}}]};
    const html=render({initialBrand:engravingBrand});
    expect(html).toContain('name="engraving_text"');expect(html).toContain('rows="3"');
    expect(html).toContain(en.engravingLimits.replace('{lines}','3').replace('{length}','24'));
    expect(html).not.toContain(en.sample);expect(html).not.toContain('id="bo-base"');
    expect(html).not.toContain('data-movement-brand');
  });
  it('writes the engraving limits in Arabic digits on the Arabic page',()=>{
    signIn();state.locale='ar';
    state.data.catalog={brand:{organization_id:engravingBrand,name:{en:'Engraving House',ar:'دار النقش'},sample:false},
      items:[{kind:'engraving',id:'60000000-0000-4000-8000-000000000009',revision:1,component:'case',label:{en:'Engraving',ar:'نقش'},
        base_models:['house-watch'],calibers:['as-fitted'],available:true,details:{position:'case_back',max_lines:3,max_line_length:24}}]};
    const html=render({initialBrand:engravingBrand});
    expect(html).toContain(ar.engravingLimits.replace('{lines}','٣').replace('{length}','٢٤'));
    expect(html).not.toContain(ar.engravingLimits.replace('{lines}','3').replace('{length}','24'));
  });
  it('shows a saved engraving and turns the watch to its case back',()=>{
    signIn();
    const option={kind:'engraving' as const,component:'case' as const,option_id:'60000000-0000-4000-8000-000000000009',option_revision:1,reference_ids:[],current:true,engraving_text:'For Rania\n1998',
      definition:{component:'case' as const,label:{en:'Engraving',ar:'نقش'},base_models:['atelier-38'],calibers:['manual-01'],available:true,details:{position:'case_back' as const,max_lines:3,max_line_length:24}}};
    state.data.configuration={...saved,selections:[option]};
    const html=render({initialConfiguration:saved.id});
    expect(html).toContain('For Rania\n1998');expect(html).toContain('data-engraving="For Rania\n1998"');expect(html).toContain('data-back="false"');
    expect(html).toContain(en.quoted);expect(html).not.toContain('+$0');
  });
  it('prices a saved engraving the brand lists a price for in its line and the total',()=>{
    signIn();
    const option={kind:'engraving' as const,component:'case' as const,option_id:'60000000-0000-4000-8000-000000000009',option_revision:1,reference_ids:[],current:true,engraving_text:'For Rania',
      definition:{component:'case' as const,label:{en:'Engraving',ar:'نقش'},base_models:['atelier-38'],calibers:['manual-01'],available:true,details:{position:'case_back' as const,max_lines:3,max_line_length:24,price_change_usd_minor:15000}}};
    state.data.configuration={...saved,selections:[option]};
    const html=render({initialConfiguration:saved.id});
    expect(html).toContain(en.priceChange);expect(html.split('+150.00 USD').length-1).toBeGreaterThanOrEqual(2);expect(html).not.toContain(en.priceQuoted);
  });
  it('retains unsaved URL bindings when no canonical snapshot exists',()=>{
    signIn();
    const html=render({initialBrand:saved.brand_id,initialBase:saved.base_model,initialCaliber:saved.caliber});
    expect(html).toContain('Sample midnight');expect(html).toContain(en.summaryEmpty);
    expect(state.reads).toHaveBeenCalledWith(['brand-options','catalog',saved.brand_id]);
  });
});

 describe('indicative package amounts',()=>{
  const details={interventions:[],exclusions:[],required_tests:[],price_reference:'Synthetic reference',price_minor:12345,currency:'USD' as const,conversion:'none' as const};
  it.each(['en','ar'] as const)('displays cents as dollars in %s',locale=>{
    const html=renderToStaticMarkup(createElement(OptionDetails,{option:{...definition,id:'package',revision:1,kind:'sophistication',component:'package',details},locale,t:locale==='ar'?ar:en}));
    expect(html).toContain(formatMoney(12345,'USD',locale));
    expect(html).toContain(locale==='ar'?'١٢٣٫٤٥ USD':'123.45 USD');
  });
  it('keeps legacy or invalid amounts unavailable',()=>{
    for(const change of [{currency:'LBP' as const},{price_minor:1.5},{price_minor:-1}]){
      const html=renderToStaticMarkup(createElement(OptionDetails,{option:{...definition,id:'package',revision:1,kind:'sophistication',component:'package',details:{...details,...change}},locale:'en',t:en}));
      expect(html).toContain(en.unavailable);expect(html).not.toContain('<strong>');
    }
  });
 });

describe('official brands with no published options',()=>{
  const official=(id:string,public_name:string,kind:'brand'|'dealer',capabilities:string[])=>({id,public_name,kind,capabilities});
  beforeEach(()=>{state.session=null;state.status='signed-out';state.data={};state.brands=[];state.officialError=false;});
  it('names them and links the directory instead of saying no brand offers customization',()=>{
    state.data.official=[official('20000000-0000-4000-8000-000000000002','Synthetic unpublished brand','brand',['customization']),
      official('20000000-0000-4000-8000-000000000003','Synthetic sales brand','brand',['sales'])];
    const html=render();
    expect(html).toContain('Synthetic unpublished brand');
    expect(html).toContain(en.allBusinesses);
    expect(html).toContain('href="/en/business"');
    expect(html).not.toContain('Synthetic sales brand');
    expect(html).not.toContain(en.noBrands);
  });
  it('names several waiting brands as one list in one notice',()=>{
    state.data.official=['Synthetic first brand','Synthetic second brand','Synthetic third brand']
      .map((name,index)=>official(`20000000-0000-4000-8000-00000000001${index}`,name,'brand',['customization']));
    const html=render();
    expect(html).not.toContain(en.awaitingBrand.split('{name}')[1]);
    expect(html).toContain('<bdi>Synthetic first brand</bdi>, <bdi>Synthetic second brand</bdi>, and <bdi>Synthetic third brand</bdi>');
    expect(html).toContain(en.awaitingBrands.split('{names}')[1]);
  });
  it('offers retry instead of showing stale names or a false empty state when the official roster fails',()=>{
    state.officialError=true;
    state.data.official=[official('20000000-0000-4000-8000-000000000002','Stale unpublished brand','brand',['customization'])];
    const html=render();
    expect(html).toContain(en.unavailable);
    expect(html).toContain(en.retry);
    expect(html).not.toContain('Stale unpublished brand');
    expect(html).not.toContain(en.noBrands);
  });
  it('says no brand offers customization when the official list names none',()=>{
    state.data.official=[];
    const html=render();
    expect(html).toContain(en.emptyTitle);
    expect(html).not.toContain(en.allBusinesses);
  });
  // On 2026-12-01 the server refused an engraving it would not engrave (422 invalid_engraving) and the page
  // said the brand no longer offered the choice. The page now gives the server's own engraving reason.
  it.each([
    ['en',en,'Check the engraving lines and their length.'],
    ['ar',ar,'تحقق من نص النقش: عدد الأسطر وطول كل سطر، ثم أعد الحفظ.'],
  ] as const)('gives the engraving reason in %s when the server refuses the engraving text',(_,words,reason)=>{
    expect(errorCopy(new ApiError(422,'invalid_engraving','r'),words)).toBe(reason);
    expect(errorCopy(new ApiError(422,'invalid_engraving','r'),words)).not.toBe(words.invalid);
    // Every other refusal reads as before.
    expect(errorCopy(new ApiError(422,'invalid_option','r'),words)).toBe(words.invalid);
    expect(errorCopy(new ApiError(409,'option_unavailable','r'),words)).toBe(words.invalid);
    expect(errorCopy(new ApiError(422,'unsafe_reference','r'),words)).toBe(words.referenceError);
    expect(errorCopy(new ApiError(409,'stale_option','r'),words)).toBe(words.stale);
    expect(errorCopy(new ApiError(503,'unavailable','r'),words)).toBe(words.unavailable);
  });
  it('keeps the same translation keys',()=>{
    expect(Object.keys(en).sort()).toEqual(Object.keys(ar).sort());
  });
});
