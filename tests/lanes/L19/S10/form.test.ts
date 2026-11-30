import { describe, it, expect } from 'vitest';
import { formReducer, initialForm, type Form } from '../../../../web/features/authorized-work/form';
describe('private work draft',()=>{
  it('retains mixed-language inputs, selection and exact pending body in place',()=>{
    let state:Form=initialForm;
    for (const [field,value] of Object.entries({...initialForm.fields,job:'job-1',selected:'job-1',note:'ملاحظة طويلة Latin 🔧',part:'جزء A',before:'12',after:'-2',beforeAt:'2026-11-17T12:30:00Z',afterAt:'2026-11-17T13:05:00Z',nextAction:'مراجعة',nextActor:'person'})) {
      state=formReducer(state,{type:'field',field:field as keyof typeof initialForm.fields,value});
    }
    const before=state;
    state=formReducer(state,{type:'language'});
    expect(state).toBe(before);
    state=formReducer(state,{type:'prepare',attempt:{operation:'stable-reference',body:JSON.stringify(state.fields)}});
    const pending=state;
    state=formReducer(state,{type:'language'});
    expect(state).toBe(pending);
    state=formReducer(state,{type:'field',field:'note',value:'replacement'});
    expect(state).toBe(pending);
    state=formReducer(state,{type:'prepare',attempt:{operation:'duplicate',body:'different'}});
    expect(state).toBe(pending);
    state=formReducer(state,{type:'acknowledged',operation:'other'});
    expect(state).toBe(pending);
    state=formReducer(state,{type:'acknowledged',operation:'stable-reference'});
    expect(state.attempt).toBeNull();
    expect(state.fields).toEqual(before.fields);
  });
  it('starts a clean draft when another job is opened and keeps an unresolved one',()=>{
    // Regression: an incident written about one job stayed in the form and could be sent against another.
    let state=formReducer(initialForm,{type:'open',job:'job-a'});
    for (const [field,value] of Object.entries({kind:'damage',note:'Cracked crystal',nextActor:'person',nextAction:'Call the customer',line:'line-a',before:'4'})) {
      state=formReducer(state,{type:'field',field:field as keyof typeof initialForm.fields,value});
    }
    expect(formReducer(state,{type:'open',job:'job-a'})).toBe(state);
    const other=formReducer(state,{type:'open',job:'job-b'});
    expect(other.fields).toEqual({...initialForm.fields,job:'job-b',selected:'job-b'});
    const pending=formReducer(state,{type:'prepare',attempt:{operation:'stable-reference',body:'body'}});
    expect(formReducer(pending,{type:'open',job:'job-b'})).toBe(pending);
  });
  it('starts a fresh private partition with no previous draft',()=>{
    expect(initialForm.attempt).toBeNull();
    expect(initialForm.fields.note).toBe('');
  });
});
