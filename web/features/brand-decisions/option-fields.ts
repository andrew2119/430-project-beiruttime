import type { Component, Localized, Option } from '@contracts/contracts-catalog/options';
import type { OfferingWrite } from '@/features/brand-options/api';

export const partKinds=['color','material','dial'] as const;
export type PartKind=typeof partKinds[number];
export type Part=Extract<Option,{kind:PartKind}>;
export const components=['case','bezel','dial','hands','markers','strap','bracelet'] as const;
export const constructions=['solid','plating','coating'] as const;
export const provenances=['original','aftermarket'] as const;

export type Draft=Record<string,string>;
export type Problem='text'|'codes'|'swatch'|'thickness'|'pair'|'choice';
const identifier=/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export function isPart(option:Option):option is Part{return option.kind!=='sophistication';}
/** The saved option as the editable text of its form, or the empty form of a new one. */
export function draftOf(kind:PartKind,part?:Part):Draft{
 const pair=(name:string,value?:Localized|null)=>({[`${name}_en`]:value?.en??'',[`${name}_ar`]:value?.ar??''});
 const base:Draft={component:part?.component??(kind==='dial'?'dial':''),...pair('label',part?.label),base_models:part?.base_models.join(', ')??'',calibers:part?.calibers.join(', ')??''};
 if(kind==='color'){const details=part?.kind==='color'?part.details:undefined;return {...base,...pair('color',details?.color),...pair('finish',details?.finish),...pair('coating',details?.coating),swatch:details?.swatch??''};}
 if(kind==='material'){const details=part?.kind==='material'?part.details:undefined;return {...base,...pair('material',details?.material),grade:details?.grade??'',construction:details?.construction??'',...pair('substrate',details?.substrate),thickness:details?.thickness_micrometers==null?'':String(details.thickness_micrometers)};}
 const details=part?.kind==='dial'?part.details:undefined;
 return {...base,...pair('dial',details?.dial),...pair('hands',details?.hands),...pair('markers',details?.markers),provenance:details?.provenance??'',source_reference:details?.source_reference??''};
}
/** Codes may be separated by either comma. */
export function codes(value:string){return [...new Set(value.split(/[,،]/).map(item=>item.trim()).filter(Boolean))];}
/** The same limits the server holds, so a mistake is named beside its field before anything is sent. */
export function readDraft(kind:PartKind,draft:Draft,available:boolean,revision:number):{body:OfferingWrite|null;problems:Record<string,Problem>}{
 const problems:Record<string,Problem>={};
 const text=(name:string)=>{const value=(draft[name]??'').trim();if(value.length<1||value.length>300)problems[name]='text';return value;};
 const pair=(name:string)=>({en:text(`${name}_en`),ar:text(`${name}_ar`)});
 const list=(name:string)=>{const value=codes(draft[name]??'');if(value.length<1||value.length>20||!value.every(item=>identifier.test(item)))problems[name]='codes';return value;};
 const choice=<T extends string>(name:string,allowed:readonly T[])=>{const value=draft[name] as T;if(!allowed.includes(value))problems[name]='choice';return value;};
 const component=choice<Component>('component',kind==='dial'?['dial']:components);
 const shared={component,label:pair('label'),base_models:list('base_models'),calibers:list('calibers'),available,expected_revision:revision};
 let details:OfferingWrite['details'];
 if(kind==='color'){
  const swatch=(draft.swatch??'').trim();if(!/^#[0-9a-fA-F]{6}$/.test(swatch))problems.swatch='swatch';
  const en=(draft.coating_en??'').trim(),ar=(draft.coating_ar??'').trim();
  details={color:pair('color'),finish:pair('finish'),coating:en||ar?pair('coating'):null,swatch};
  // Named after the pair is read, so the empty side says both languages are needed.
  if(!!en!==!!ar)problems[en?'coating_ar':'coating_en']='pair';
 }else if(kind==='material'){
  const construction=choice('construction',constructions),layered=construction==='plating'||construction==='coating';
  const thickness=Number((draft.thickness??'').trim());
  if(layered&&!(Number.isInteger(thickness)&&thickness>=1&&thickness<=1000))problems.thickness='thickness';
  details={material:pair('material'),grade:text('grade'),construction,substrate:layered?pair('substrate'):null,thickness_micrometers:layered?thickness:null};
 }else details={dial:pair('dial'),hands:pair('hands'),markers:pair('markers'),provenance:choice('provenance',provenances),source_reference:text('source_reference')};
 return {body:Object.keys(problems).length?null:{...shared,details},problems};
}
/** Retiring publishes the next revision of the same definition, no longer offered. */
export function retired(part:Part):OfferingWrite{
 return {component:part.component,label:part.label,base_models:part.base_models,calibers:part.calibers,available:false,details:part.details,expected_revision:part.revision};
}
