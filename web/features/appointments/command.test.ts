import { describe, expect, it } from 'vitest';
import type { Visit, VisitSummary } from '@contracts/contracts-service/appointments';
import { VisitCommand, answerCommand, askCommand, movedOn } from './command';
import { TIMES, timeLabel } from './times';
import en from './en.json';
import ar from './ar.json';

const binding = {subject_id:'case-1',watch_id:'watch-1',actor_id:'buyer-1',organization_id:'business-1',
  source_revision:2,policy_revision:3,assignment_revision:4,quote_id:null,quote_revision:null};
const wanted = {purpose:'fit' as const,date:'2027-01-10',time:'10:00',minutes:30,instant:null};
const ids = () => {let next = 0;return () => `id-${++next}`;};
const summary:VisitSummary = {schema_version:'appointments.v1',appointment_id:'visit-1',subject_id:'case-1',watch_id:'watch-1',
  organization_id:'business-1',revision:1,source_revision:2,policy_revision:3,assignment_revision:4,quote_id:null,
  quote_revision:null,purpose:'fit',civil_time:'2027-01-10T10:00',timezone:'Asia/Beirut',instant:'2027-01-10T08:00:00Z',
  duration_minutes:30,repeated_time_confirmed:false,state:'requested',business_name:'Example business'};

describe('visit changes',()=>{
  it('asks for a new visit with the chosen Beirut time and no assumed instant',()=>{
    expect(askCommand(binding,wanted,null,ids())).toMatchObject({...binding,kind:'request',expected_revision:0,
      operation_id:'id-1',appointment_id:'id-2',civil_time:'2027-01-10T10:00',timezone:'Asia/Beirut',
      selected_instant:null,repeated_time_confirmed:false,duration_minutes:30,purpose:'fit'});
  });
  it('moves an existing visit from the revision on screen',()=>{
    expect(askCommand(binding,wanted,{...summary,revision:5},ids())).toMatchObject(
      {kind:'reschedule',appointment_id:'visit-1',expected_revision:5});
  });
  it('names which of two repeated clock times was chosen',()=>{
    const command = askCommand(binding,{...wanted,instant:'2026-10-24T20:30:00Z'},null,ids());
    expect(command).toMatchObject({selected_instant:'2026-10-24T20:30:00Z',repeated_time_confirmed:true});
  });
  it('confirms exactly the visit that was shown, as the person answering',()=>{
    const command = answerCommand(summary,'staff-1','confirm',ids());
    expect(command).toMatchObject({kind:'confirm',actor_id:'staff-1',expected_revision:1,civil_time:summary.civil_time,
      duration_minutes:30,source_revision:2,assignment_revision:4,selected_instant:null});
    expect(answerCommand({...summary,repeated_time_confirmed:true},'staff-1','cancel',ids()).selected_instant).toBe(summary.instant);
    expect(Object.keys(command)).not.toContain('business_name');
  });
});

describe('a visit that is being moved',()=>{
  it('stands while the list shows what was opened',()=>{
    expect(movedOn(summary,[summary])).toBe(false);
  });
  it('needs another look once it was confirmed, cancelled or dropped from the list',()=>{
    expect(movedOn(summary,[{...summary,revision:2,state:'confirmed'}])).toBe(true);
    expect(movedOn(summary,[{...summary,state:'cancelled'}])).toBe(true);
    expect(movedOn(summary,[])).toBe(true);
  });
});

describe('an unanswered change',()=>{
  const command = askCommand(binding,wanted,null,ids());
  const visit = {operation_id:command.operation_id,appointment_id:command.appointment_id} as Visit;
  it('stays the same request until it is answered, in either language',()=>{
    const state = new VisitCommand();
    const saved = state.begin(command);
    expect(Object.isFrozen(saved)).toBe(true);
    expect(state.begin({...command,operation_id:'different',purpose:'assessment'})).toBe(saved);
    expect(state.pending).toBe(saved);
  });
  it('is only closed by its own answer',()=>{
    const state = new VisitCommand();state.begin(command);
    expect(()=>state.acknowledge({...visit,operation_id:'different'})).toThrow('operation_mismatch');
    expect(state.pending).toEqual(command);
    state.acknowledge(visit);
    expect(state.pending).toBeNull();
  });
  it('is forgotten when access changes',()=>{
    const state = new VisitCommand();state.begin(command);state.clear();
    expect(state.pending).toBeNull();
  });
  it('has the same words in both languages',()=>{
    expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
    for (const value of [...Object.values(en),...Object.values(ar)]) expect(value.trim()).not.toBe('');
  });
});

it('offers every quarter hour once, written for the reader',()=>{
  expect(new Set(TIMES).size).toBe(96);expect(TIMES[0]).toBe('06:00');expect(TIMES[95]).toBe('05:45');
  expect(timeLabel('14:15','en')).toBe('2:15 PM');
  expect(timeLabel('14:15','ar')).toContain('٢:١٥');
});
