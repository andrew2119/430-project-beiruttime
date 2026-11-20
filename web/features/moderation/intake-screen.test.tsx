import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
import type { IntakeDetail } from './api';
import { IntakeEditor, OrganizationIntake } from './intake-screen';
import { Submissions } from './submissions';
import { operationsRequest } from './api';

const effects=vi.hoisted(()=>[] as (()=>void)[]);
vi.mock('react',async load=>({
  ...await load<typeof import('react')>(),
  useEffect:(effect:()=>void)=>{effects.push(effect);},
}));
vi.mock('./api',()=>({operationsRequest:vi.fn(),mutation:vi.fn((method,key,body,revision)=>({method,key,body,revision}))}));

const source=vi.hoisted(()=>({currency:'USD',loading:false,error:undefined as unknown,commandError:undefined as unknown}));
vi.mock('./common',()=>({
  useCopy:()=>({t:(key:string)=>key,locale:'en'}),
  useResource:()=>({data:{id:'test-record',revision:2,order_id:'test-order',
    private_record:{currency:source.currency,fee_minor:0}},loading:source.loading,error:source.error,refresh:vi.fn()}),
  useCommand:()=>({pending:false,invoke:vi.fn(),error:source.commandError}),
  CommandState:()=>null, FeatureFrame:()=>null, LoadState:()=>null,
}));
vi.mock('./evidence-panel',()=>({default:()=> <form data-testid="evidence-upload"><input type="file"/></form>}));

function editor(currency:IntakeDetail['private_record']['currency']) {
  source.currency=currency;
  return renderToStaticMarkup(<IntakeEditor token="test-access" id="test-record"
    query="?organization_id=test-business" submissions={new Submissions()} onSave={()=>{}}/>);
}

describe('historical intake read boundary',()=>{
  it('keeps the form and file input present but disabled during refresh',()=>{
    source.loading=true;
    const html=editor('USD');
    source.loading=false;
    expect(html).toContain('saveIntake');
    expect(html).toContain('type="file"');
    expect(html).toContain('disabled');
  });
  it('clears private inputs when current access is denied',()=>{
    source.error=new ApiError(403,'forbidden','test-reference');
    const html=editor('USD');
    source.error=undefined;
    expect(html).not.toContain('saveIntake');
    expect(html).not.toContain('type="file"');
  });
  it('suppresses both record editing and evidence uploads for historical currency',()=>{
    const html=editor('LBP');
    expect(html).toContain('legacyCurrency');
    expect(html).not.toContain('<form');
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain('saveIntake');
  });
  it('preserves record editing and evidence uploads for current dollar records',()=>{
    const html=editor('USD');
    expect(html).toContain('saveIntake');
    expect(html).toContain('data-testid="evidence-upload"');
  });
});

 describe('private intake denial after an uncertain upload',()=>{
  it.each([401,403])('removes retained bytes and recovery after denial %s',async status=>{
    const submissions=new Submissions();
    const name='evidence:?organization_id=test-business:test-record';
    const upload=submissions.prepare(name,'intake/records/test-record/evidence?organization_id=test-business',
      {content_base64:'synthetic-private-bytes'},2);
    submissions.prepare('intake:test-record','intake/records/test-record',{reported_issue:'Private test context'},2);
    vi.mocked(operationsRequest).mockRejectedValueOnce(new ApiError(408,'timeout','test-reference'));
    await expect(submissions.send(name,upload,'test-access',new AbortController().signal,'service-operations')).rejects.toThrow();
    effects.length=0;
    source.error=new ApiError(status,'forbidden','test-reference');
    const changed=vi.fn();
    const html=renderToStaticMarkup(<IntakeEditor token="test-access" id="test-record"
      query="?organization_id=test-business" submissions={submissions} onSave={()=>{}} onUploadChange={changed}/>);
    source.error=undefined;
    for(const effect of effects.splice(0))effect();
    expect(html).not.toContain('type="file"');
    expect(submissions.evidence()).toEqual([]);
    expect(submissions.has('intake:test-record')).toBe(false);
    expect(changed).toHaveBeenCalledOnce();
  });
});

describe('intake save access denial',()=>{
  it.each([401,403])('clears the whole private view after save denial %s',status=>{
    const submissions=new Submissions();
    submissions.prepare('evidence:test-record','test-path',{content_base64:'synthetic-private-bytes'},2);
    submissions.prepare('intake:test-record','test-path',{reported_issue:'Private test context'},2);
    effects.length=0;
    source.commandError=new ApiError(status,'forbidden','test-reference');
    const changed=vi.fn();
    const html=renderToStaticMarkup(<IntakeEditor token="test-access" id="test-record"
      query="?organization_id=test-business" submissions={submissions} onSave={()=>{}} onUploadChange={changed}/>);
    source.commandError=undefined;
    for(const effect of effects.splice(0))effect();
    expect(html).not.toContain('saveIntake');
    expect(html).not.toContain('evidence-upload');
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain('test-record');
    expect(submissions.evidence()).toEqual([]);
    expect(submissions.has('intake:test-record')).toBe(false);
    expect(changed).toHaveBeenCalledOnce();
  });
});


describe('private queue denial',()=>{
  it.each([401,403])('removes private controls without a pending submission %s',status=>{
    source.error=new ApiError(status,'forbidden','test-reference');
    const html=renderToStaticMarkup(<OrganizationIntake token="test-access" organizationId="test-business" submissions={new Submissions()} onUploadChange={()=>{}}/>);
    source.error=undefined;
    expect(html).not.toContain('saveIntake');
    expect(html).not.toContain('type="file"');
    expect(html).not.toContain('test-record');
    expect(html).not.toContain('newIntake');
  });
});
