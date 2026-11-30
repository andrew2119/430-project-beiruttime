import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fixtures from '../../../packages/contracts-comms/seller-workspace/action-fixtures.json';
import { ApiError } from '@/lib/api/client';
const state=vi.hoisted(()=>({locale:'en' as 'en'|'ar',data:null as unknown,error:null as unknown,command:null as unknown,result:null as unknown,nullIndex:0,retry:null as null|(()=>Promise<void>),post:vi.fn()}));
vi.mock('@/features/identity/session',()=>({authenticatedRequest:state.post}));
vi.mock('@beirut-time/ui/foundation',async importOriginal=>{
  const actual=await importOriginal<typeof import('@beirut-time/ui/foundation')>();
  return {...actual,Button:(props:React.ComponentProps<typeof actual.Button>)=>{
    if(props.children==='Try again') state.retry=props.onClick as unknown as ()=>Promise<void>;
    return createElement(actual.Button,props);
  }};
});
vi.mock('react',async importOriginal=>{
  const actual=await importOriginal<typeof import('react')>();
  return {...actual,useState:(initial:unknown)=>{
    if(initial===null) {const index=state.nullIndex++ % 3;if(index===0 && state.result) return [state.result,vi.fn()];if(index===2 && state.command) return [state.command,vi.fn()];}
    return actual.useState(initial);
  }};
});
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('./reads',()=>({useScopedRead:()=>({data:state.data,error:state.error,isError:!!state.error,isFetching:false,refetch:vi.fn()})}));
import { pendingKey, readPending, retainPending, settlePending } from './pending-command';
import RecordAction, { boundedNote, recordAddress } from './record-action';
const props={fingerprint:'current',organization:null,section:'questions',recordId:fixtures.success.row.id,revision:'1'};
describe('source record screen',()=>{
  it('bounds bilingual answers without splitting emoji',()=>{expect(Array.from(boundedNote('⌚'.repeat(2001)))).toHaveLength(2000);});
  it('bounds destination identity before reading',()=>{
    expect(recordAddress('other',props.recordId,'1',null)).toBeNull();
    expect(recordAddress('offers','../private','1',null)).toBeNull();
    expect(recordAddress('offers',props.recordId,'0',null)).toBeNull();
    expect(recordAddress('offers',props.recordId,'1','selected')).toContain('organization_id=selected');
  });
  it.each(['en','ar'] as const)('shows a source-permitted answer in %s',locale=>{
    state.locale=locale;state.error=null;state.data=fixtures.success;
    const html=renderToStaticMarkup(createElement(RecordAction,props));
    expect(html).toContain(locale==='en'?'Send answer':'إرسال الإجابة');
    expect(html).toContain('workspace-record-note');
    expect(html).toContain(fixtures.success.row.title);
    expect(html).toContain(locale==='en'?'Synthetic demonstration':'عرض توضيحي ببيانات اصطناعية');
  });
  it.each([401,403,409])('hides retained private record after %s',status=>{
    state.data=fixtures.success;state.error=new ApiError(status,'denied','');
    const html=renderToStaticMarkup(createElement(RecordAction,props));
    expect(html).not.toContain(fixtures.success.row.title);
    expect(html).not.toContain('textarea');
  });
  it('retries the exact uncertain command after a stale reconnect read',async()=>{
    state.nullIndex=0;state.command={operation_id:fixtures.duplicate.row.operation_id,expected_revision:1,watch_id:fixtures.success.row.watch_id,action:'reply',text:'Answer · إجابة'};
    state.data=undefined;state.error=new ApiError(409,'stale_revision','');state.locale='en';
    const html=renderToStaticMarkup(createElement(RecordAction,props));
    expect(html).toContain(fixtures.duplicate.row.operation_id);
    expect(html).toContain('Try again');
    expect(html).not.toContain('textarea');
    state.post.mockResolvedValue(fixtures.duplicate);
    expect(state.retry).not.toBeNull();
    await state.retry!();
    expect(state.post).toHaveBeenCalledWith(expect.stringContaining('expected_revision=1'),expect.objectContaining({method:'POST',accessFingerprint:'current',body:JSON.stringify(state.command)}));
    state.command=null;state.retry=null;
  });
  it.each([401,403,404,409,422,503])('recovers after a POST response of %s',async status=>{
    state.nullIndex=0;state.locale='en';state.result=null;state.command=null;state.retry=null;
    state.data=undefined;state.error=new ApiError(409,'stale_revision','');
    const key=pendingKey(null,props.section,props.recordId);
    const command={operation_id:fixtures.duplicate.row.operation_id!,expected_revision:1,watch_id:fixtures.success.row.watch_id,action:'reply' as const,text:'Retained answer · إجابة'};
    const address=recordAddress(props.section,props.recordId,'1',null)!;
    retainPending(props.fingerprint,key,{address,command});
    renderToStaticMarkup(createElement(RecordAction,props));
    state.post.mockRejectedValueOnce(new ApiError(status,'source_response',''));
    await state.retry!();
    expect(readPending(props.fingerprint,key)).toEqual(status===503?{address,command}:null);
    state.nullIndex=0;state.error=null;state.data={...fixtures.success,row:{...fixtures.success.row,revision:2}};
    const reopened=renderToStaticMarkup(createElement(RecordAction,{...props,revision:'2'}));
    if(status===503) {
      expect(reopened).toContain(command.operation_id);
      expect(reopened).toContain('Try again');
    } else {
      expect(reopened).not.toContain(command.operation_id);
      expect(reopened).toContain('Send answer');
      expect(reopened).toContain('textarea');
    }
    settlePending(props.fingerprint,key);state.retry=null;
  });
  it.each(['pending','held'] as const)('keeps the exact command recoverable after a %s receipt',async waitingState=>{
    state.nullIndex=0;state.locale='en';
    state.command={operation_id:fixtures.duplicate.row.operation_id,expected_revision:1,watch_id:fixtures.success.row.watch_id,action:'reply',text:'Answer · إجابة'};
    state.result={...fixtures.duplicate,row:{...fixtures.duplicate.row,state:waitingState}};
    state.data=undefined;state.error=new ApiError(409,'stale_revision','');
    const html=renderToStaticMarkup(createElement(RecordAction,props));
    expect(html).toContain('Try again');
    expect(html).toContain(fixtures.duplicate.row.title);
    expect(html).not.toContain('textarea');
    state.post.mockResolvedValue(fixtures.duplicate);
    await state.retry!();
    expect(state.post).toHaveBeenLastCalledWith(expect.stringContaining('expected_revision=1'),expect.objectContaining({body:JSON.stringify(state.command)}));
    state.result=fixtures.duplicate;state.nullIndex=0;
    const settled=renderToStaticMarkup(createElement(RecordAction,props));
    expect(settled).toContain('The source acknowledged this action');
    expect(settled).not.toContain('Try again');
    state.result=null;state.command=null;state.retry=null;
  });
  it('restores an unresolved command on a newly mounted record with a newer revision',async()=>{
    state.nullIndex=0;state.command=null;state.result=null;state.locale='en';
    state.data=undefined;state.error=new ApiError(409,'stale_revision','');state.retry=null;
    const key=pendingKey(null,props.section,props.recordId);
    const command={operation_id:fixtures.duplicate.row.operation_id!,expected_revision:1,watch_id:fixtures.success.row.watch_id,action:'reply' as const,text:'Retained answer · إجابة'};
    const address=recordAddress(props.section,props.recordId,'1',null)!;
    retainPending(props.fingerprint,key,{address,command});
    const html=renderToStaticMarkup(createElement(RecordAction,{...props,revision:'2'}));
    expect(html).toContain(command.operation_id);
    expect(html).not.toContain('textarea');
    state.post.mockResolvedValue(fixtures.duplicate);
    await state.retry!();
    expect(state.post).toHaveBeenLastCalledWith(address,expect.objectContaining({body:JSON.stringify(command)}));
    settlePending(props.fingerprint,key);state.retry=null;
  });
  it.each(['en','ar'] as const)('keeps bid management unavailable for the selected business in %s',locale=>{
    state.nullIndex=0;state.result=null;state.command=null;state.error=null;state.locale=locale;
    const organization='00000000-0000-4000-8000-000000000099';
    state.data={...fixtures.success,organization_id:organization,section:'bids',actions:[],row:{...fixtures.success.row,organization_id:organization}};
    const html=renderToStaticMarkup(createElement(RecordAction,{...props,organization,section:'bids'}));
    expect(html).toContain(locale==='en'?'Auction management is unavailable':'إدارة المزاد غير متاحة');
    expect(html).not.toContain('/seller/auctions');
    expect(html).toContain(`organization_id=${organization}`);
  });
  it('does not expose a command during an outage',()=>{
    state.data=fixtures.success;state.error=new ApiError(503,'unavailable','');
    const html=renderToStaticMarkup(createElement(RecordAction,props));
    expect(html).not.toContain('textarea');
  });
});
