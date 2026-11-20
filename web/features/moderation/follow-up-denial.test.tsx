import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
import ModerationScreen from './moderation-screen';
import { FollowUpDrafts } from './follow-up-drafts';
const effects=vi.hoisted(()=>[] as (()=>void)[]);
const source=vi.hoisted(()=>({error:undefined as unknown}));
vi.mock('react',async load=>({...await load<typeof import('react')>(),useEffect:(effect:()=>void)=>{effects.push(effect);}}));
vi.mock('next/navigation',()=>({useRouter:()=>({replace:vi.fn()})}));
vi.mock('./drafts',()=>({reportChoices:()=>({}),saveReportChoices:vi.fn()}));
vi.mock('./common',()=>({
  useCopy:()=>({t:(key:string)=>key,locale:'en'}),
  useResource:()=>({data:{items:[{id:'test-case',revision:2,can_follow_up:true,next_action:'Private test action'}],total:1},loading:false,refresh:vi.fn()}),
  useCommand:()=>({pending:false,error:source.error,invoke:vi.fn()}),
  FeatureFrame:({children}:{children:React.ReactNode})=><div>{children}</div>,
  LoadState:()=> <p>Access unavailable</p>,CommandState:()=>null,
}));
describe('follow-up access denial',()=>{
  it.each([401,403])('clears drafts and removes private controls after denial %s',status=>{
    effects.length=0;
    const clear=vi.spyOn(FollowUpDrafts.prototype,'clear');
    source.error=new ApiError(status,'forbidden','test-reference');
    const html=renderToStaticMarkup(<ModerationScreen token="test-access"/>);
    for(const effect of effects.splice(0))effect();
    expect(clear).toHaveBeenCalledOnce();
    expect(html).toContain('Access unavailable');
    expect(html).not.toContain('Private test action');
    expect(html).not.toContain('test-case');
    expect(html).toContain('submitReport');
    clear.mockRestore();source.error=undefined;
  });
});
