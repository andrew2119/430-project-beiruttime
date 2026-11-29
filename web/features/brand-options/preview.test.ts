import { describe, expect, it } from 'vitest';
import type { Component, Option } from '@contracts/contracts-catalog/options';
import { previewAppearance, type PreviewChoice } from './preview';
const text={en:'Sample',ar:'نموذج'};
const color=(component:Component,swatch:string):PreviewChoice=>({kind:'color',component,details:{color:text,finish:text,coating:null,swatch}});
const material=(component:Component,extra:{swatch?:string;surface?:'metal'|'brushed'|'matte'|'gloss'}):PreviewChoice=>({kind:'material',component,
  details:{material:text,grade:'316L',construction:'solid',substrate:null,thickness_micrometers:null,...extra} as Option['details']});
describe('component-bound preview appearance',()=>{
  it('does not paint the dial when a case color is chosen',()=>{
    const appearance=previewAppearance([color('case','#a8afb0')]);
    expect(appearance.case).toEqual({color:'#a8afb0'});expect(appearance.dial).toBeUndefined();
  });
  it('binds every component to its own part of the model',()=>{
    const appearance=previewAppearance([color('crystal','#d8e8ff'),color('markers','#222222'),color('hands','#111111'),color('crown','#444444'),color('strap','#333333')]);
    expect(appearance).toEqual({crystal:{color:'#d8e8ff'},indices:{color:'#222222'},hands:{color:'#111111'},crown:{color:'#444444'},strap:{color:'#333333'}});
    expect(previewAppearance([color('bracelet','#555555')]).strap).toEqual({color:'#555555'});
    expect(previewAppearance([color('package','#555555')])).toEqual({});
  });
  it('takes the surface from the material and lets a color choice win over the material color',()=>{
    const appearance=previewAppearance([color('case','#111111'),material('case',{swatch:'#c9a35c',surface:'brushed'})]);
    expect(appearance.case).toEqual({color:'#111111',metalness:0.95,roughness:0.45});
    expect(previewAppearance([material('case',{swatch:'#c9a35c'})]).case).toEqual({color:'#c9a35c'});
    expect(previewAppearance([material('case',{})])).toEqual({});
  });
  it('ignores injected CSS values rather than passing them to the renderer',()=>{
    expect(previewAppearance([color('case','url(https://invalid.example/pixel)')])).toEqual({});
  });
});
