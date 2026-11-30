import { describe, expect, it } from 'vitest';
import { codes, draftOf, readDraft, retired, type Draft, type Part } from './option-fields';

const color:Part={id:'00000000-0000-4000-8000-000000000010',revision:3,kind:'color',component:'bezel',label:{en:'Sample color',ar:'لون تجريبي'},base_models:['Base-1','Base-2'],calibers:['CAL-1'],available:true,
  details:{color:{en:'Blue',ar:'أزرق'},finish:{en:'Matte',ar:'غير لامع'},coating:null,swatch:'#123456'}};
const material:Draft={...draftOf('material'),component:'case',label_en:'Steel',label_ar:'فولاذ',base_models:'Base-1',calibers:'CAL-1',material_en:'Steel',material_ar:'فولاذ',grade:'316L',construction:'solid'};

describe('a brand option form',()=>{
  it('publishes a saved option back unchanged at its current revision',()=>{
    const {body,problems}=readDraft('color',draftOf('color',color),true,color.revision);
    expect(problems).toEqual({});
    expect(body).toEqual({component:'bezel',label:color.label,base_models:color.base_models,calibers:color.calibers,available:true,details:color.details,expected_revision:3});
  });
  it('retires the same definition without changing anything else',()=>{
    expect(retired(color)).toEqual({component:'bezel',label:color.label,base_models:color.base_models,calibers:color.calibers,available:false,details:color.details,expected_revision:3});
  });
  it('splits codes on either comma and drops repeats',()=>{expect(codes('Base-1, Base-2،Base-1,')).toEqual(['Base-1','Base-2']);});
  it('names every missing field of an empty form and sends nothing',()=>{
    const {body,problems}=readDraft('dial',draftOf('dial'),true,0);
    expect(body).toBeNull();
    expect(Object.keys(problems).sort()).toEqual(['base_models','calibers','dial_ar','dial_en','hands_ar','hands_en','label_ar','label_en','markers_ar','markers_en','provenance','source_reference']);
  });
  it('wants a coating in both languages or in neither',()=>{
    const {body,problems}=readDraft('color',{...draftOf('color',color),coating_en:'Clear'},true,3);
    expect(body).toBeNull();expect(problems).toEqual({coating_ar:'pair'});
  });
  it('refuses a swatch or a code the server would refuse',()=>{
    expect(readDraft('color',{...draftOf('color',color),swatch:'blue',calibers:'two words'},true,3).problems).toEqual({swatch:'swatch',calibers:'codes'});
  });
  it('sends no base material or thickness for a solid material',()=>{
    const {body}=readDraft('material',{...material,substrate_en:'Brass',substrate_ar:'نحاس',thickness:'5'},true,0);
    expect(body?.details).toMatchObject({construction:'solid',substrate:null,thickness_micrometers:null});
  });
  it('needs a base material and a whole thickness for a layered material',()=>{
    expect(Object.keys(readDraft('material',{...material,construction:'plating',thickness:'1001'},true,0).problems).sort()).toEqual(['substrate_ar','substrate_en','thickness']);
    expect(readDraft('material',{...material,construction:'plating',substrate_en:'Brass',substrate_ar:'نحاس',thickness:'5'},true,0).body?.details).toMatchObject({thickness_micrometers:5});
  });
});
