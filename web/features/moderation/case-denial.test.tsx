import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
import { CasePanel } from './moderation-screen';
import { Submissions } from './submissions';
const effects=vi.hoisted(()=>[] as (()=>void)[]);
vi.mock('react',async load=>({...await load<typeof import('react')>(),useEffect:(effect:()=>void)=>{effects.push(effect);}}));
const state=vi.hoisted(()=>({error:undefined as unknown}));
vi.mock('./common',()=>({
  useCopy:()=>({t:(key:string)=>key,locale:'en'}),
  useResource:()=>({data:{id:'test-case',revision:2,evidence:'Private test evidence',can_decide:true,can_appeal:true},loading:false,refresh:vi.fn()}),
  useCommand:()=>({pending:false,error:state.error,invoke:vi.fn()}),
  LoadState:()=> <p>Access unavailable</p>,CommandState:()=>null,
}));
describe('confirmed case access denial',()=>{
  it.each([401,403])('hides loaded evidence and controls after denial %s',status=>{
    state.error=new ApiError(status,'forbidden','test-reference');
    const submissions=new Submissions();
    submissions.prepare('decision:test-case','moderation/cases/test-case/decisions',{reason:'Private test reason'},2);
    const clearDrafts=vi.fn();
    effects.length=0;
    const html=renderToStaticMarkup(<CasePanel token="test-access" id="test-case" submissions={submissions} onAccessDenied={clearDrafts} onChange={()=>{}}/>);
    for(const effect of effects.splice(0))effect();
    expect(submissions.has('decision:test-case')).toBe(false);
    expect(clearDrafts).toHaveBeenCalledWith('test-case');
    state.error=undefined;
    expect(html).toContain('Access unavailable');
    expect(html).not.toContain('Private test evidence');
    expect(html).not.toContain('saveDecision');
    expect(html).not.toContain('submitAppeal');
  });
});
