import type { Component, Kind, Option } from '@contracts/contracts-catalog/options';

export type PreviewPart = 'case'|'bezel'|'crystal'|'dial'|'indices'|'hands'|'crown'|'strap';
export type PreviewFinish = {color?:string;metalness?:number;roughness?:number};
export type PreviewAppearance = Partial<Record<PreviewPart,PreviewFinish>>;
export type PreviewChoice = {kind:Kind;component:Component;details:Option['details']};

const PARTS: Partial<Record<Component,PreviewPart>> = {case:'case',bezel:'bezel',crystal:'crystal',dial:'dial',
  markers:'indices',hands:'hands',crown:'crown',strap:'strap',bracelet:'strap'};
const SURFACES = {metal:{metalness:1,roughness:0.22},brushed:{metalness:0.95,roughness:0.45},
  matte:{metalness:0,roughness:0.8},gloss:{metalness:0.1,roughness:0.12}} as const;

// Only a plain six-digit colour reaches the renderer; anything else leaves the model's own finish.
const colour = (value:unknown) => typeof value==='string'&&/^#[\da-f]{6}$/i.test(value)?value:undefined;

// How a finishing package leaves the case and crown: brushing changes only the surface, a black coating the colour too.
const CASE_FINISHES = {polished:{metalness:1,roughness:0.22},brushed:{metalness:0.95,roughness:0.45},
  black:{color:'#2b2d31',metalness:0.9,roughness:0.35}} as const;

// A part with no choice keeps the model's own look. Later steps win: the material, then a dial design's colour,
// then a finishing package's case finish, then a colour choice.
export function previewAppearance(choices:PreviewChoice[]):PreviewAppearance {
  const appearance:PreviewAppearance={};
  for(const kind of ['material','dial','sophistication','color'] as const) {
    for(const choice of choices) {
      if(choice.kind!==kind)continue;
      if(kind==='sophistication') {
        const finish=(choice.details as {case_finish?:unknown}).case_finish;
        if(typeof finish!=='string'||!Object.hasOwn(CASE_FINISHES,finish))continue;
        for(const part of ['case','crown'] as const)appearance[part]={...appearance[part],...CASE_FINISHES[finish as keyof typeof CASE_FINISHES]};
        continue;
      }
      const part=PARTS[choice.component];
      if(!part)continue;
      const details=choice.details as {swatch?:unknown;surface?:unknown};
      const swatch=colour(details.swatch);
      const surface=typeof details.surface==='string'&&Object.hasOwn(SURFACES,details.surface)
        ?SURFACES[details.surface as keyof typeof SURFACES]:undefined;
      if(swatch||surface)appearance[part]={...appearance[part],...surface,...(swatch?{color:swatch}:{})};
    }
  }
  return appearance;
}
