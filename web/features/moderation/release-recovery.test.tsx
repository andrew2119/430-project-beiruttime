import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
import { operationsRequest } from './api';
import { ReleaseRecovery } from './moderation-screen';
import { Submissions } from './submissions';

vi.mock('./common',()=>({useCopy:()=>({t:(key:string)=>key,locale:'en'})}));
vi.mock('./api',()=>({operationsRequest:vi.fn(),mutation:vi.fn((method,key,body,revision)=>({method,key,body,revision}))}));

describe('release recovery outside queue rows',()=>{
  it('keeps recovery visible without a queue row or dialog and retries the retained command',async()=>{
    const submissions=new Submissions();
    const original=submissions.prepare('release:test-case','moderation/cases/test-case/release',{reason:'Original test reason'},2);
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(408,'timeout','test-reference'));
    await expect(submissions.send('release:test-case',original,'test-access',new AbortController().signal)).rejects.toThrow();
    for(let refresh=0;refresh<3;refresh++) {
      const html=renderToStaticMarkup(<ReleaseRecovery submissions={submissions} pending={false} retry={()=>{}}/>);
      expect(html).toContain('retryRelease');
      expect(html).toContain('test-case');
      expect(html).toContain(original.operationId);
    }
    const retained=submissions.releases()[0];
    expect(retained).toEqual({id:'test-case',submission:original});
    vi.mocked(operationsRequest).mockResolvedValueOnce({revision:3});
    await submissions.send(`release:${retained.id}`,retained.submission,'test-access',new AbortController().signal);
    expect(operationsRequest).toHaveBeenLastCalledWith('test-access','trust',original.path,expect.objectContaining({key:original.operationId,body:{reason:'Original test reason'},revision:2}));
    expect(renderToStaticMarkup(<ReleaseRecovery submissions={submissions} pending={false} retry={()=>{}}/>)).toBe('');
  });
  it('excludes other commands and clears with replacement access',()=>{
    const submissions=new Submissions();
    submissions.prepare('report','moderation/reports',{evidence:'Private test context'});
    expect(submissions.releases()).toEqual([]);
    submissions.prepare('release:test-case','moderation/cases/test-case/release',{reason:'Test reason'},2);
    const html=renderToStaticMarkup(<ReleaseRecovery submissions={submissions} pending retry={()=>{}}/>);
    expect(html).toContain('disabled');
    expect(html).not.toContain('Private test context');
    expect(renderToStaticMarkup(<ReleaseRecovery submissions={new Submissions()} pending={false} retry={()=>{}}/>)).toBe('');
  });
});
