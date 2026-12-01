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
  it('paints the dial face with a dial design, under a colour choice and over the dial material',()=>{
    const design=(swatch?:string):PreviewChoice=>({kind:'dial',component:'dial',details:{dial:text,hands:text,markers:text,provenance:'original',source_reference:'arz-dial-01',...(swatch?{swatch}:{})}});
    expect(previewAppearance([design('#c4c7cc')])).toEqual({dial:{color:'#c4c7cc'}});
    expect(previewAppearance([design('#e8dcc0')]).dial).not.toEqual(previewAppearance([design('#c4c7cc')]).dial);
    expect(previewAppearance([material('dial',{swatch:'#f1ead8',surface:'gloss'}),design('#4a3426')]).dial).toEqual({color:'#4a3426',metalness:0.1,roughness:0.12});
    expect(previewAppearance([design('#4a3426'),color('dial','#1b2f55')]).dial).toEqual({color:'#1b2f55'});
    expect(previewAppearance([design()])).toEqual({});
  });
  it('finishes the case and crown with a finishing package, under a colour choice and over the material',()=>{
    const finishing=(case_finish?:string):PreviewChoice=>({kind:'sophistication',component:'package',details:{interventions:[text],exclusions:[],required_tests:[],
      price_reference:'arz-finishing-2026',price_minor:25000,currency:'USD',conversion:'none',...(case_finish?{case_finish}:{})} as Option['details']});
    const gold=material('case',{swatch:'#c9a35c',surface:'metal'});
    expect(previewAppearance([gold,finishing('brushed')]).case).toEqual({color:'#c9a35c',metalness:0.95,roughness:0.45});
    expect(previewAppearance([finishing('brushed')]).crown).toEqual({metalness:0.95,roughness:0.45});
    expect(previewAppearance([gold,finishing('black')]).case).toEqual({color:'#2b2d31',metalness:0.9,roughness:0.35});
    expect(previewAppearance([finishing('black'),color('case','#111111')]).case).toEqual({color:'#111111',metalness:0.9,roughness:0.35});
    expect(previewAppearance([finishing(),finishing('gilded')])).toEqual({});
  });
  it('ignores injected CSS values rather than passing them to the renderer',()=>{
    expect(previewAppearance([color('case','url(https://invalid.example/pixel)')])).toEqual({});
  });
});
