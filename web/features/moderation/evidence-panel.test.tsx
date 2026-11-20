import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Submissions } from './submissions';
import EvidencePanel, { EvidenceRecovery, privateUploadBody } from './evidence-panel';
import { ApiError } from '@/lib/api/client';
import { operationsRequest } from './api';

vi.mock('./api',()=>({operationsRequest:vi.fn(),mutation:vi.fn((method,key,body,revision)=>({method,key,body,revision}))}));

const effects=vi.hoisted(()=>[] as (()=>void)[]);
vi.mock('react',async load=>({...await load<typeof import('react')>(),useEffect:(effect:()=>void)=>{effects.push(effect);}}));

const commandState=vi.hoisted(()=>({error:undefined as unknown}));
vi.mock('./common',()=>({
  useCopy:()=>({t:(key:string)=>key,locale:'ar'}),
  useResource:()=>({data:{items:[]},loading:false,refresh:vi.fn()}),
  useCommand:()=>({pending:false,invoke:vi.fn(),error:commandState.error}),
  CommandState:()=>null,LoadState:()=>null,
}));

describe('private evidence controls',()=>{
  it('labels the evidence choice and private file before attachment',()=>{
    const html=renderToStaticMarkup(<EvidencePanel submissions={new Submissions()} token="test-access" id="test-record" revision={2} query="?organization_id=test-business" onChange={()=>{}}/>);
    expect(html).toContain('evidenceKind');
    expect(html).toContain('condition_photo');
    expect(html).toContain('role="combobox"');
    expect(html).toMatch(/<label[^>]+for="([^"]+)"[^>]*>privateFile<\/label><input id="\1"/);
    expect(html).toContain('type="file"');
    expect(html).toContain('accept="image/jpeg,image/png,image/webp,application/pdf"');
    expect(html).toContain('attachPrivate');
    expect(html).toContain('disabled=""');
  });
});


describe('private upload recovery outside replaceable records',()=>{
  it('retains bytes and the original command through record and business switches',async()=>{
    const submissions=new Submissions();
    const name='evidence:?organization_id=test-business:test-record';
    const original=submissions.prepare(name,'intake/records/test-record/evidence?organization_id=test-business',
      {kind:'condition_photo',media_type:'image/png',content_base64:'synthetic-private-file'},2);
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(408,'timeout','test-reference'));
    await expect(submissions.send(name,original,'test-access',new AbortController().signal,'service-operations')).rejects.toThrow();
    for(const selected of ['test-other-record','test-other-business','test-record']) {
      const html=renderToStaticMarkup(<EvidenceRecovery key={selected} token="test-access" submissions={submissions} onChange={()=>{}}/>);
      expect(html).toContain('retryEvidence');
      expect(html).toContain(original.operationId);
      expect(html).not.toContain('synthetic-private-file');
    }
    const recovery=submissions.evidence()[0];
    expect(recovery).toEqual({name,submission:original});
    vi.mocked(operationsRequest).mockResolvedValueOnce({id:'test-evidence'});
    await submissions.send(recovery.name,recovery.submission,'test-access',new AbortController().signal,'service-operations');
    expect(operationsRequest).toHaveBeenLastCalledWith('test-access','service-operations',original.path,
      expect.objectContaining({key:original.operationId,revision:2,body:original.body}));
    expect(submissions.evidence()).toEqual([]);
    expect(renderToStaticMarkup(<EvidenceRecovery token="test-access" submissions={new Submissions()} onChange={()=>{}}/>)).toBe('');
  });
  it('enables retry without a newly selected file when the record returns',()=>{
    const submissions=new Submissions();
    submissions.prepare('evidence:?organization_id=test-business:test-record','test-path',{content_base64:'synthetic-private-file'},2);
    const html=renderToStaticMarkup(<EvidencePanel token="test-access" id="test-record" revision={3} query="?organization_id=test-business" submissions={submissions} onChange={()=>{}}/>);
    const submit=html.match(/<button[^>]*type="submit"[^>]*>[\s\S]*?<\/button>/)?.[0];
    expect(submit).toContain('retry');
    expect(submit).not.toContain('disabled');
  });
});

 describe('private file access denial',()=>{
  it('rejects conversion completed after a private read denial',async()=>{
    let finish!:()=>void;
    class Reader {
      result='data:image/png;base64,synthetic-private-bytes';
      onload!:()=>void;
      readAsDataURL() {finish=()=>this.onload();}
    }
    vi.stubGlobal('FileReader',Reader);
    try {
      const submissions=new Submissions();
      const body=privateUploadBody({type:'image/png'} as File,'condition_photo',submissions,new AbortController().signal);
      submissions.clearPrivateIntake();
      finish();
      await expect(body).rejects.toMatchObject({status:403});
      expect(submissions.evidence()).toEqual([]);
    } finally {vi.unstubAllGlobals();}
  });
  it.each([401,403])('removes the upload input after command denial %s',status=>{
    commandState.error=new ApiError(status,'forbidden','test-reference');
    const html=renderToStaticMarkup(<EvidencePanel submissions={new Submissions()} token="test-access" id="test-record" revision={2} query="?organization_id=test-business" onChange={()=>{}}/>);
    commandState.error=undefined;
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain('attachPrivate');
  });
});


describe('evidence denial reaches the private editor',()=>{
  it.each([401,403])('propagates denial without any pending submission %s',status=>{
    commandState.error=new ApiError(status,'forbidden','test-reference');
    const denied=vi.fn();
    effects.length=0;
    renderToStaticMarkup(<EvidencePanel token="test-access" id="test-record" revision={2} query="?organization_id=test-business" submissions={new Submissions()} onChange={()=>{}} onAccessDenied={denied}/>);
    for(const effect of effects.splice(0))effect();
    expect(denied).toHaveBeenCalledWith(commandState.error);
    commandState.error=undefined;
  });
});


describe('recovery access denial',()=>{
  it.each([401,403])('propagates denial after retained uploads are cleared %s',status=>{
    commandState.error=new ApiError(status,'forbidden','test-reference');
    const denied=vi.fn();
    effects.length=0;
    renderToStaticMarkup(<EvidenceRecovery token="test-access" submissions={new Submissions()} onChange={()=>{}} onAccessDenied={denied}/>);
    for(const effect of effects.splice(0))effect();
    expect(denied).toHaveBeenCalledWith(commandState.error);
    commandState.error=undefined;
  });
});
