import type { Component, Configuration, Option } from '@contracts/contracts-catalog/options';
import type { PartFinish, WatchPart } from '@/features/watch3d/watch-model';

/** The finish of each watch part the buyer has coloured; a part left out keeps the model's own look. */
export type PreviewAppearance = Partial<Record<WatchPart, PartFinish>>;

const PARTS: Partial<Record<Component, WatchPart>> = {case:'case',bezel:'bezel',dial:'dial',hands:'hands',markers:'indices',strap:'strap',bracelet:'strap'};

/** The saved colours, then the option being looked at on top, each on its own part of the watch. */
export function previewAppearance(config:Configuration|null, selected?:Option):PreviewAppearance {
  const appearance:PreviewAppearance={};
  const apply=(component:Component,swatch:unknown)=>{
    const part=PARTS[component];
    // Only a plain six-digit colour reaches the renderer; anything else leaves the model's own finish.
    if(!part||typeof swatch!=='string'||!/^#[\da-f]{6}$/i.test(swatch))return;
    appearance[part]={color:swatch};
  };
  for(const choice of config?.selections??[]) {
    if(choice.kind==='color'&&'swatch' in choice.definition.details)apply(choice.component,choice.definition.details.swatch);
  }
  if(selected?.kind==='color')apply(selected.component,selected.details.swatch);
  return appearance;
}
