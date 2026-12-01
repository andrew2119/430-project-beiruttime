import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
import type { BrandRequest } from '@contracts/contracts-catalog/request-drafts/v2';
import type { DecisionReadiness } from '@contracts/contracts-catalog/brand-decisions/v1';
import en from './en.json';
import ar from './ar.json';
const state=vi.hoisted(()=>({
  locale:'en',signedIn:true,roles:['brand'],tab:'',current:{} as Record<string,unknown>,ready:{} as Record<string,unknown>,
  rules:{} as Record<string,unknown>,catalog:{} as Record<string,unknown>,movements:{} as Record<string,unknown>,request:null as BrandRequest|null,
}));
vi.mock('@/features/identity/session',()=>({
  useSession:()=>state.signedIn?{access_fingerprint:'sample-brand',principal:{actor:{organization_id:brand},organizations:[brand],organization_grants:[{organization_id:brand,roles:['brand'],permissions:[]}]}}:null,
  signInHref:()=>'/en/account',authenticatedRequest:vi.fn(),
}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:'sample-brand',roles:state.roles})}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('next/navigation',()=>({useRouter:()=>({push:vi.fn(),replace:vi.fn()}),useSearchParams:()=>new URLSearchParams('organization_id='+brand+(state.tab?'&tab='+state.tab:''))}));
vi.mock('./references',()=>({default:()=>createElement('div',null,'Sample private reference')}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:(read:{key:unknown[]}|null)=>({refetch:vi.fn(),isPending:false,isFetching:false,error:null,...(
  read===null?{}:
  read.key[0]==='brand-requests'?{data:{items:[state.request],next_cursor:null}}:
  read.key[0]==='brand-decision'?state.current:read.key[0]==='brand-decision-ready'?state.ready:
  read.key[0]==='compatibility-rules'?state.rules:read.key[0]==='brand-option-catalog'?state.catalog:
  read.key[0]==='brand-movement-choices'?state.movements:{data:{items:[{id:brand,public_name:'Sample brand'}]}}
)})}));
vi.mock('@/shell/foundation/page',()=>({
  PageFrame:({children}:{children:ReactNode})=>createElement('section',null,children),
  PageBody:({children}:{children:ReactNode})=>createElement('div',null,children),
  PageHeader:({title,count,tools,tabs}:{title:string;count?:ReactNode;tools?:ReactNode;tabs?:ReactNode})=>createElement('header',null,createElement('h1',null,title),count&&createElement('p',null,count),tools,tabs),
}));
import BrandDecisions from './view';
import { findRule, publishedRule } from './rules';
const id=(number:number)=>`00000000-0000-4000-8000-${String(number).padStart(12,'0')}`;
const brand=id(2);
const part=(number:number)=>({option_id:id(number),option_revision:1,definition:{label:{en:'Sample part',ar:'قطعة تجريبية'}}});
const request:BrandRequest={
  id:id(1),draft_id:id(8),revision:1,buyer_id:id(3),brand_id:brand,status:'submitted',configuration_digest:'a'.repeat(64),
  watch_context:'owned_watch',watch_reference:'Sample watch',scope_intent:'Sample private scope',notes:'Sample private notes',
  created_at:'2026-11-05T10:00:00Z',configuration:{
    brand_id:brand,base_model:'Sample base',caliber:'Sample caliber',reference_ids:[id(9)],
    movement_mounting:{case:'Sample case',dial:'Sample dial',hands:'Sample hands',functions:[]},
    selections:{color:part(10),material:part(11),dial:part(12),sophistication:part(13),movement:part(14)},
  },
};
const option=(number:number,kind:string,name:string,available=true)=>({id:id(number),revision:1,kind,component:kind==='dial'?'dial':'case',label:{en:name,ar:name},base_models:['Base-1'],calibers:['CAL-1'],available,details:{swatch:'#123456'}});
const rule={id:id(30),revision:1,option_ids:[id(10),id(11),id(12),id(13),id(14)],base_model:'Base-1',caliber:'CAL-1',mounting:{case:'c',dial:'d',hands:'h',functions:['date','day']},status:'valid' as const,reason:'Sample technical basis'};
function render(){return renderToStaticMarkup(createElement(BrandDecisions));}
function available():{data:DecisionReadiness}{return {data:{status:'available',execution_authority:false,bindings:{
  watch_id:id(20),request_id:request.id,request_revision:1,brand_id:brand,subject_id:request.buyer_id,approver_id:id(4),
  assessment_id:id(5),assessment_revision:1,quote_id:id(6),quote_revision:1,grant_id:id(7),grant_revision:1,
  amount_minor:515000,currency:'USD',purpose:'brand_approval',consent_revision:1,assignment_revision:1,
}}};}
beforeEach(()=>{
  state.locale='en';state.signedIn=true;state.roles=['brand'];state.tab='';state.request=request;state.current={data:{status:'not_decided',execution_authority:false}};
  state.ready={data:{status:'unavailable',code:'approval_unavailable',execution_authority:false}};
  state.rules={data:{items:[]}};state.catalog={data:{items:[]}};state.movements={data:{items:[],partial:false}};
});
describe('brand decision availability and private scope',()=>{
  it('does not treat a truthy unavailable read as current approval bindings',()=>{
    const html=render();expect(html).toContain(en.prerequisitesUnavailable);expect(html).not.toContain(en.ready);expect(html).not.toContain('5,150.00 USD');
  });
  it('shows only an explicitly available bounded amount',()=>{
    state.ready=available();const html=render();expect(html).toContain(en.ready);expect(html).toContain('5,150.00 USD');
  });
  it('does not reuse cached bindings after a failed recheck',()=>{
    state.ready={...available(),error:new ApiError(503,'unavailable','')};const html=render();expect(html).not.toContain(en.ready);expect(html).not.toContain('5,150.00 USD');
  });
  it('does not reuse cached bindings while their recheck is running',()=>{
    state.ready={...available(),isFetching:true};expect(render()).not.toContain(en.ready);
  });
  it('removes private scope and reference previews on a known record permission denial',()=>{
    state.current={data:{status:'not_decided'},error:new ApiError(403,'forbidden','')};const html=render();expect(html).toContain(en.denied);expect(html).not.toContain('Sample private scope');expect(html).not.toContain('Sample private notes');expect(html).not.toContain('Sample private reference');
  });
  it('provides honest recovery when current rules could not load',()=>{
    state.rules={error:new ApiError(503,'unavailable','')};expect(render()).toContain(en.ruleError);
  });
  // Regression (inbox 172, 3): the Arabic decision page showed each choice's revision in Latin digits ("· 1").
  it('writes each chosen option revision in Arabic digits on the Arabic decision page',()=>{
    state.locale='ar';const scope=render().match(/<dl class="bd-scope"[\s\S]*?<\/dl>/)?.[0]??'';
    expect(scope).toContain('١');expect(scope).not.toMatch(/[0-9]/);
  });
  it('renders unavailable prerequisites and rule errors in Arabic',()=>{
    state.locale='ar';state.rules={error:new ApiError(503,'unavailable','')};const html=render();expect(html).toContain(ar.prerequisitesUnavailable);expect(html).toContain(ar.ruleError);
  });
  it.each(['en','ar'] as const)('shows a guest the sign-in state without the brand workspace choice in %s',locale=>{
    state.locale=locale;state.signedIn=false;const t=locale==='ar'?ar:en;
    const html=render();
    expect(html).toContain(t.brandsOnly);expect(html).toContain(t.signInBody);expect(html).toContain('href="/en/account"');
    expect(html).not.toContain(t.chooseOrganization);expect(html).not.toContain(t.organization);expect(html).not.toContain('role="combobox"');expect(html).not.toContain('<select');expect(html).not.toContain('role="radiogroup"');
  });
});
describe.each([['en',en],['ar',ar]] as const)('the brand customization views in %s',(locale,t)=>{
  beforeEach(()=>{state.locale=locale;});
  it('offers a brand its requests, rules and options',()=>{
    const html=render();
    expect(html).toContain('role="radiogroup"');expect(html).toContain(t.requestsTab);expect(html).toContain(t.rulesTab);expect(html).toContain(t.optionsTab);
  });
  it.each(['rules','options'])('never shows the %s view or its tab outside a brand',tab=>{
    state.tab=tab;state.roles=['dealer'];const html=render();
    expect(html).toContain(t.brandsOnly);expect(html).not.toContain('role="radiogroup"');expect(html).not.toContain(t.addRule);expect(html).not.toContain(t.colorAdd);
  });
  it('lists published rules and offers a new one without any customer request',()=>{
    state.tab='rules';state.rules={data:{items:[rule]}};state.catalog={data:{items:[option(10,'color','Sample color')]}};
    const html=render();
    expect(html).toContain('Sample technical basis');expect(html).toContain(t.valid);expect(html).toContain(`${t.color}: Sample color`);expect(html).toContain(t.unlistedOption);expect(html).toContain(t.addRule);
    expect(html).not.toContain('Sample private scope');
  });
  it('says plainly when no rule exists yet',()=>{
    state.tab='rules';const html=render();expect(html).toContain(t.rulesEmpty);expect(html).toContain(t.addRule);
  });
  it('keeps a failed rule list apart from an empty one',()=>{
    state.tab='rules';state.rules={error:new ApiError(503,'unavailable','')};const html=render();expect(html).toContain(t.rulesError);expect(html).not.toContain(t.rulesEmpty);expect(html).not.toContain(t.addRule);
  });
  it('lists colour, material and dial options with add, edit and retire',()=>{
    state.tab='options';state.catalog={data:{items:[option(10,'color','Sample color'),option(11,'material','Sample retired material',false),option(13,'sophistication','Sample finishing')]}};
    const html=render();
    expect(html).toContain(t.colorAdd);expect(html).toContain(t.materialAdd);expect(html).toContain(t.dialAdd);expect(html).toContain(t.dialEmpty);
    expect(html).not.toContain('Sample finishing');
    expect(html).toContain(`aria-label="${t.editOption} Sample color"`);expect(html).toContain(`aria-label="${t.retireOption} Sample color"`);
    expect(html).toContain(`aria-label="${t.editOption} Sample retired material"`);expect(html).not.toContain(`aria-label="${t.retireOption} Sample retired material"`);
  });
});
describe('a published rule is revised, not duplicated',()=>{
  const wanted={base_model:'Base-1',caliber:'CAL-1',option_ids:[...rule.option_ids].reverse(),mounting:{...rule.mounting,functions:['day','date']}};
  it('matches the same combination with its options in any order',()=>{expect(findRule([rule],{...wanted,mounting:rule.mounting})?.id).toBe(rule.id);});
  it('leaves a rule stored with another function order to the buyers who saved that order',()=>{expect(findRule([rule],wanted)).toBeUndefined();});
  it('revises it from the standalone form without changing the stored function order',()=>{
    expect(publishedRule([rule],wanted)).toEqual({id:rule.id,revision:rule.revision,mounting:rule.mounting});
  });
  it('prefers the rule stored in exactly the wanted order',()=>{
    const exact={...rule,id:id(98),mounting:wanted.mounting};
    expect(publishedRule([rule,exact],wanted)?.id).toBe(exact.id);expect(findRule([rule,exact],wanted)?.id).toBe(exact.id);
  });
  it('does not match another fitting or another option',()=>{
    const same={...wanted,mounting:rule.mounting};
    expect(publishedRule([rule],{...same,mounting:{...same.mounting,case:'other'}})).toBeUndefined();
    expect(publishedRule([rule],{...same,option_ids:[...rule.option_ids.slice(1),id(99)]})).toBeUndefined();
  });
});
