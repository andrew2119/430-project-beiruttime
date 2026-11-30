import { describe, expect, it } from 'vitest';
import type { Component, Configuration, Option } from '@contracts/contracts-catalog/options';
import { previewAppearance } from './preview';
const color=(component:Component,swatch:string):Option=>({id:component,revision:1,kind:'color',component,label:{en:'Sample',ar:'نموذج'},base_models:['base'],calibers:['caliber'],available:true,
  details:{color:{en:'Sample',ar:'نموذج'},finish:{en:'Brushed',ar:'مصقول'},coating:null,swatch}});
function saved(...options:Option[]):Configuration {
  return {id:'configuration',brand_id:'brand',base_model:'base',caliber:'caliber',revision:1,state:'saved_not_submitted',feasibility:'not_assessed',reference_ids:[],updated_at:'2026-11-04T07:00:00Z',
    selections:options.map(option=>{const {id,revision,kind,...definition}=option;return {kind,component:option.component,option_id:id,option_revision:revision,reference_ids:[],definition,current:true};})};
}
describe('component-bound watch colours',()=>{
  it('leaves every part as built when nothing is chosen',()=>{
    expect(previewAppearance(null)).toEqual({});
  });
  it('does not paint the dial when a case color is chosen',()=>{
    expect(previewAppearance(null,color('case','#a8afb0'))).toEqual({case:{color:'#a8afb0'}});
  });
  it('preserves saved component colors and lays the active choice on top',()=>{
    const appearance=previewAppearance(saved(color('case','#a8afb0'),color('bezel','#252b2a')),color('case','#c9a35c'));
    expect(appearance).toEqual({case:{color:'#c9a35c'},bezel:{color:'#252b2a'}});
  });
  it('binds hands, markers, strap and bracelet colors to their watch parts',()=>{
    const appearance=previewAppearance(saved(color('hands','#111111'),color('markers','#222222'),color('strap','#333333')));
    expect(appearance).toEqual({hands:{color:'#111111'},indices:{color:'#222222'},strap:{color:'#333333'}});
    expect(previewAppearance(null,color('bracelet','#444444'))).toEqual({strap:{color:'#444444'}});
  });
  it('ignores injected values rather than passing them to the renderer',()=>{
    expect(previewAppearance(null,color('case','url(https://invalid.example/pixel)'))).toEqual({});
  });
});
