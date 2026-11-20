import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/client';
import { correctableFollowUp, FollowUpDrafts } from './follow-up-drafts';

describe('follow-up drafts across queue refreshes',()=>{
  it('keeps independent drafts when rows disappear or pages change',()=>{
    const drafts=new FollowUpDrafts();
    drafts.edit('first','reason','سبب عربي / Latin 💬');
    drafts.edit('first','next_action','Arrange coverage');
    drafts.edit('second','reason','Another case');
    expect(drafts.read('first')).toEqual({reason:'سبب عربي / Latin 💬',next_action:'Arrange coverage'});
    expect(drafts.read('second').reason).toBe('Another case');
  });
  it('retries an uncertain submission with its original reference, payload and revision',()=>{
    const drafts=new FollowUpDrafts();
    drafts.edit('case','reason','Current follow-up');
    drafts.edit('case','next_action','Arrange coverage');
    const submitted=drafts.prepare('case',2);
    drafts.edit('case','reason','Changed after timeout');
    expect(drafts.prepare('case',3)).toBe(submitted);
    expect(drafts.prepare('case',3).body.reason).toBe('Current follow-up');
    expect(drafts.prepare('case',3).revision).toBe(2);
    expect(submitted.operationId).toBeTruthy();
    drafts.complete('case');
    expect(drafts.read('case')).toEqual({reason:'',next_action:''});
    expect(drafts.prepare('case',3).operationId).not.toBe(submitted.operationId);
  });
  it('has no draft or pending reference in a replacement access scope',()=>{
    const previous=new FollowUpDrafts();
    previous.edit('case','reason','Private context');
    const reference=previous.prepare('case',2).operationId;
    const current=new FollowUpDrafts();
    expect(current.read('case')).toEqual({reason:'',next_action:''});
    expect(current.prepare('case',2).operationId).not.toBe(reference);
  });
  it.each([[409,'stale_revision'],[422,'invalid_request']])('allows correction after conclusive rejection %s', (status,code)=>{
    const drafts=new FollowUpDrafts();
    drafts.edit('case','reason','Current reason');
    const original=drafts.prepare('case',2);
    if(correctableFollowUp(new ApiError(status,code,'reference')))drafts.reject('case',original);
    drafts.edit('case','next_action','Corrected action');
    const corrected=drafts.prepare('case',3);
    expect(corrected.revision).toBe(3);
    expect(corrected.operationId).not.toBe(original.operationId);
    expect(corrected.body).toEqual({reason:'Current reason',next_action:'Corrected action'});
  });
  it.each([[503,'unavailable'],[408,'timeout'],[409,'idempotency_conflict']])('preserves uncertainty or conflict for %s', (status,code)=>{
    expect(correctableFollowUp(new ApiError(status,code,'reference'))).toBe(false);
  });
  it('does not unlock a newer submission for an older rejection',()=>{
    const drafts=new FollowUpDrafts();
    const original=drafts.prepare('case',2);
    drafts.reject('case',original);
    const current=drafts.prepare('case',3);
    drafts.reject('case',original);
    expect(drafts.prepare('case',4)).toBe(current);
  });
});

 it('clears private follow-up drafts and submitted references after access denial',()=>{
  const drafts=new FollowUpDrafts();
  drafts.edit('case','reason','Private test reason');
  drafts.edit('case','next_action','Private test next action');
  const original=drafts.prepare('case',2);
  drafts.clear();
  expect(drafts.read('case')).toEqual({reason:'',next_action:''});
  expect(drafts.prepare('case',2).operationId).not.toBe(original.operationId);
});
