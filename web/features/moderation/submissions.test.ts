import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
import { operationsRequest } from './api';
import { Submissions, intakeRevisionChanged } from './submissions';

vi.mock('./api',()=>({operationsRequest:vi.fn(),mutation:vi.fn((method,key,body,revision)=>({method,key,body,revision}))}));

describe('immutable private submissions',()=>{
  it.each(['report','decision','appeal','release'])('recovers %s after timeout, refresh and changed input',async name=>{
    const store=new Submissions();
    const body={reason:'سبب / Latin 💬',action:'hide'};
    const original=store.prepare(name,'moderation/example',body,2);
    body.reason='Changed input';
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(503,'unavailable','test-reference'));
    await expect(store.send(name,original,'test-access',new AbortController().signal)).rejects.toThrow();
    expect(store.prepare(name,'another-path',{reason:'Changed'},9)).toBe(original);
    expect(original.body.reason).toBe('سبب / Latin 💬');
    expect(original.revision).toBe(2);
    vi.mocked(operationsRequest).mockResolvedValueOnce({id:'test-case'});
    await store.send(name,original,'test-access',new AbortController().signal);
    expect(operationsRequest).toHaveBeenLastCalledWith('test-access','trust','moderation/example',expect.objectContaining({key:original.operationId,body:original.body,revision:2}));
    expect(store.has(name)).toBe(false);
    expect(store.prepare(name,'moderation/example',body,9).operationId).not.toBe(original.operationId);
  });
  it.each([[409,'stale_revision'],[422,'invalid_request']])('permits correction after conclusive rejection %s',async(status,code)=>{
    const store=new Submissions();
    const original=store.prepare('decision','case',{reason:'Original'},2);
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(status,code,'test-reference'));
    await expect(store.send('decision',original,'test-access',new AbortController().signal)).rejects.toThrow();
    const corrected=store.prepare('decision','case',{reason:'Corrected'},3);
    expect(corrected.operationId).not.toBe(original.operationId);
    expect(corrected.revision).toBe(3);
  });
  it('permits a corrected report after a definitive missing target',async()=>{
    const store=new Submissions();
    const original=store.prepare('report','moderation/reports',{target_id:'test-missing'});
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(404,'not_found','test-reference'));
    await expect(store.send('report',original,'test-access',new AbortController().signal)).rejects.toThrow();
    expect(store.has('report')).toBe(false);
    const corrected=store.prepare('report','moderation/reports',{target_id:'test-current'});
    expect(corrected.operationId).not.toBe(original.operationId);
    expect(corrected.body.target_id).toBe('test-current');
  });
  it.each(['POST','PUT'] as const)('retains an uncertain intake %s across editor replacement',async method=>{
    const store=new Submissions();
    const name='intake:test-business:test-record';
    const original=store.prepare(name,'intake/records?organization_id=test-business',{reported_issue:'Original issue',fee_minor:1234},2);
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(503,'unavailable','test-reference'));
    await expect(store.send(name,original,'test-access',new AbortController().signal,'service-operations',method)).rejects.toThrow();
    expect(store.get(name)).toBe(original);
    expect(store.prepare(name,'changed-path',{reported_issue:'Changed issue'},3)).toBe(original);
    vi.mocked(operationsRequest).mockResolvedValueOnce({id:'test-record'});
    await store.send(name,store.get(name)!,'test-access',new AbortController().signal,'service-operations',method);
    expect(operationsRequest).toHaveBeenLastCalledWith('test-access','service-operations',original.path,expect.objectContaining({method,key:original.operationId,body:original.body,revision:2}));
    expect(store.has(name)).toBe(false);
  });
  it('retains release payload and revision when the dialog reopens after timeout',async()=>{
    const store=new Submissions();
    const name='release:test-case';
    const original=store.prepare(name,'moderation/cases/test-case/release',{reason:'Original release reason'},2);
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(408,'timeout','test-reference'));
    await expect(store.send(name,original,'test-access',new AbortController().signal)).rejects.toThrow();
    const reopened=store.prepare(name,'moderation/cases/test-case/release',{reason:'Edited release reason'},5);
    expect(reopened).toBe(original);
    expect(store.body(name)?.reason).toBe('Original release reason');
    vi.mocked(operationsRequest).mockResolvedValueOnce({revision:3});
    await store.send(name,reopened,'test-access',new AbortController().signal);
    expect(operationsRequest).toHaveBeenLastCalledWith('test-access','trust',original.path,expect.objectContaining({key:original.operationId,body:{reason:'Original release reason'},revision:2}));
    expect(store.has(name)).toBe(false);
  });
  it('retains evidence bytes and revision across refresh and timeout',async()=>{
    const store=new Submissions();
    const original=store.prepare('evidence','test-path',{content_base64:'test-file-bytes'},2);
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(408,'timeout','test-reference'));
    await expect(store.send('evidence',original,'test-access',new AbortController().signal,'service-operations')).rejects.toThrow();
    expect(store.prepare('evidence','test-path',{content_base64:'changed-test-bytes'},3)).toBe(original);
    vi.mocked(operationsRequest).mockResolvedValueOnce({id:'test-evidence'});
    await store.send('evidence',original,'test-access',new AbortController().signal,'service-operations');
    expect(operationsRequest).toHaveBeenLastCalledWith('test-access','service-operations','test-path',expect.objectContaining({key:original.operationId,body:original.body,revision:2}));
  });
  it('clears private submissions with a replacement access scope',()=>{
    const old=new Submissions();
    old.prepare('report','reports',{evidence:'Private synthetic context'});
    expect(new Submissions().body('report')).toBeUndefined();
  });
});

it('blocks an old intake draft until its source revision is reconciled',()=>{
  expect(intakeRevisionChanged(2,2)).toBe(false);
  expect(intakeRevisionChanged(2,3)).toBe(true);
  expect(intakeRevisionChanged(3,3)).toBe(false);
  expect(intakeRevisionChanged(undefined,3)).toBe(true);
});


describe('definitive intake correction',()=>{
  it.each(['custody_scope_mismatch','custody_unconfirmed','immutable_custody','intake_exists'])('unlocks the retained draft after %s',async code=>{
    const store=new Submissions();
    const name='intake:test-business:test-record';
    const draft={custody_receipt_id:'test-wrong-receipt',reported_issue:'سبب / Latin 💬',fee_minor:1234};
    const original=store.prepare(name,'intake/records/test-record',draft,2);
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(409,code,'test-reference'));
    await expect(store.send(name,original,'test-access',new AbortController().signal,'service-operations','PUT')).rejects.toThrow();
    expect(store.has(name)).toBe(false);
    expect(draft).toEqual(original.body);
    const corrected=store.prepare(name,original.path,{...draft,custody_receipt_id:'test-current-receipt'},2);
    expect(corrected.operationId).not.toBe(original.operationId);
    expect(corrected.body.reported_issue).toBe(draft.reported_issue);
    expect(corrected.body.fee_minor).toBe(1234);
  });
  it.each([[408,'timeout'],[503,'unavailable'],[409,'idempotency_conflict'],[409,'unknown_conflict']])('keeps the original intake reference for %s %s',async(status,code)=>{
    const store=new Submissions();
    const name='intake:test-business:test-record';
    const original=store.prepare(name,'intake/records/test-record',{reported_issue:'Original test draft'},2);
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(status,code,'test-reference'));
    await expect(store.send(name,original,'test-access',new AbortController().signal,'service-operations','PUT')).rejects.toThrow();
    expect(store.prepare(name,'changed-path',{reported_issue:'Changed'},3)).toBe(original);
  });
});

describe('private intake access revocation',()=>{
  it.each([401,403])('clears uncertain private submissions after denial %s',async status=>{
    const store=new Submissions();
    const name='evidence:?organization_id=test-business:test-record';
    const upload=store.prepare(name,'intake/records/test-record/evidence?organization_id=test-business',
      {content_base64:'synthetic-private-bytes'},2);
    store.prepare('intake:test-business:test-record','intake/records/test-record',{reported_issue:'Private test context'},2);
    store.prepare('release:test-case','moderation/cases/test-case/release',{reason:'Test reason'},2);
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(408,'timeout','test-reference'));
    await expect(store.send(name,upload,'test-access',new AbortController().signal,'service-operations')).rejects.toThrow();
    expect(store.evidence()).toHaveLength(1);
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(status,'forbidden','test-reference'));
    await expect(store.send(name,upload,'test-access',new AbortController().signal,'service-operations')).rejects.toThrow();
    expect(store.evidence()).toEqual([]);
    expect(store.has('intake:test-business:test-record')).toBe(false);
    expect(store.releases()).toHaveLength(1);
    const calls=vi.mocked(operationsRequest).mock.calls.length;
    await expect(store.send(name,upload,'test-access',new AbortController().signal,'service-operations')).rejects.toThrow();
    expect(vi.mocked(operationsRequest).mock.calls).toHaveLength(calls);
  });
  it('clears retained bytes on a denied private read',()=>{
    const store=new Submissions();
    store.prepare('evidence:test-record','test-path',{content_base64:'synthetic-private-bytes'},2);
    expect(store.clearPrivateIntake()).toBe(true);
    expect(store.evidence()).toEqual([]);
    expect(store.clearPrivateIntake()).toBe(false);
  });
});

describe('moderation access denial',()=>{
  it.each([401,403])('clears affected case submissions after denial %s',async status=>{
    const store=new Submissions();
    const original=store.prepare('decision:test-case','moderation/cases/test-case/decisions',{reason:'Private test reason'},2);
    store.prepare('appeal:test-case','moderation/cases/test-case/appeals',{reason:'Private test appeal'},2);
    store.prepare('release:test-case','moderation/cases/test-case/release',{reason:'Test release'},2);
    const other=store.prepare('decision:test-other','moderation/cases/test-other/decisions',{reason:'Other test reason'},2);
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(status,'forbidden','test-reference'));
    await expect(store.send('decision:test-case',original,'test-access',new AbortController().signal)).rejects.toThrow();
    expect(store.has('decision:test-case')).toBe(false);
    expect(store.has('appeal:test-case')).toBe(false);
    expect(store.has('release:test-case')).toBe(false);
    expect(store.get('decision:test-other')).toBe(other);
    const calls=vi.mocked(operationsRequest).mock.calls.length;
    await expect(store.send('decision:test-case',original,'test-access',new AbortController().signal)).rejects.toThrow();
    expect(vi.mocked(operationsRequest).mock.calls).toHaveLength(calls);
  });
});
