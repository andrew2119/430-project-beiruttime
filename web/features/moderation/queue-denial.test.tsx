import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
import ModerationScreen from './moderation-screen';
import { Submissions } from './submissions';

const effects=vi.hoisted(()=>[] as (()=>void)[]);
const retained=vi.hoisted(()=>({seed:false,operationId:''}));
vi.mock('react',async load=>({...await load<typeof import('react')>(),useEffect:(effect:()=>void)=>{effects.push(effect);}}));
vi.mock('./submissions',async load=>{
  const original=await load<typeof import('./submissions')>();
  return {...original,Submissions:class extends original.Submissions {
    constructor(){
      super();
      if(retained.seed)retained.operationId=this.prepare('release:test-private-release-case','moderation/cases/test-private-release-case/release',{reason:'Private test release reason'},2).operationId;
    }
  }};
});

const commandState=vi.hoisted(()=>({status:0,calls:0}));
const queueState=vi.hoisted(()=>({stale:false,status:403,caseDenied:false,reviewer:false}));

vi.mock('next/navigation',()=>({useRouter:()=>({replace:vi.fn()})}));
vi.mock('./drafts',()=>({
  reportChoices:()=>({target_kind:'listing',target_id:'test-listing',category:'other'}),
  saveReportChoices:vi.fn(),
}));
vi.mock('./common',()=>({
  useCopy:()=>({t:(key:string)=>key,locale:'en'}),
  useResource:(_token:string,_service:string,path:string)=>path.includes('?offset=')?{
    error:queueState.status===200?undefined:new ApiError(queueState.status,'forbidden','test-queue-reference'),
    data:queueState.stale?{items:[{id:'test-private-case',revision:2,can_claim:true,can_release:true,can_follow_up:true,next_action:'Private test action'}],total:1,next_offset:50}:undefined,
    loading:false,refresh:vi.fn(),
  }:{
    error:queueState.caseDenied?new ApiError(403,'forbidden','test-case-reference'):undefined,
    data:{id:'test-party-case',revision:3,target_kind:'listing',status:'decided',
      can_decide:queueState.reviewer,can_appeal:!queueState.reviewer,evidence:queueState.reviewer?'Private test reviewer evidence':undefined,review_signals:[],audit:[],delivery:'none'},
    loading:false,refresh:vi.fn(),
  },
  useCommand:()=>({pending:false,invoke:vi.fn(),error:commandState.calls++===0&&commandState.status?new ApiError(commandState.status,'forbidden','test-command-reference'):undefined}),
  FeatureFrame:({children}:{children:React.ReactNode})=><div>{children}</div>,
  LoadState:({error}:{error?:unknown})=>error?<p>Queue access denied</p>:null,
  CommandState:()=>null,
}));

const deniedQueues=[
  {status:401,stale:false},
  {status:401,stale:true},
  {status:403,stale:false},
  {status:403,stale:true},
];

describe('reporting and appeals without reviewer permission',()=>{
  beforeEach(()=>{
    Object.assign(queueState,{stale:false,status:403,caseDenied:false,reviewer:false});
    effects.length=0;retained.seed=false;commandState.status=0;commandState.calls=0;
  });
  it.each([401,403])('clears loaded reviewer content after claim or release denial %s with a successful queue read',status=>{
    Object.assign(queueState,{status:200,stale:true,reviewer:true});
    const loaded=renderToStaticMarkup(<ModerationScreen token="test-reviewer-access" initialCase="test-reviewer-case"/>);
    expect(loaded).toContain('Private test reviewer evidence');
    expect(loaded).toContain('saveDecision');
    effects.length=0;
    commandState.status=status;commandState.calls=0;retained.seed=true;
    const clear=vi.spyOn(Submissions.prototype,'clearReviewerSubmissions');
    try {
      const html=renderToStaticMarkup(<ModerationScreen token="test-reviewer-access" initialCase="test-reviewer-case"/>);
      expect(html).toContain('Queue access denied');
      for(const privateText of ['Private test reviewer evidence','saveDecision','Private test action','test-private-case','pendingReleases','retryRelease',retained.operationId])expect(html).not.toContain(privateText);
      expect(html).toContain('submitReport');
      for(const effect of effects.splice(0))effect();
      expect(clear).toHaveBeenCalled();
      expect((clear.mock.contexts[0] as unknown as Submissions).releases()).toEqual([]);
      queueState.reviewer=false;commandState.calls=0;retained.seed=false;
      const party=renderToStaticMarkup(<ModerationScreen token="test-party-access" initialCase="test-party-case"/>);
      expect(party).toContain('submitAppeal');
      expect(party).toContain('submitReport');
    } finally {clear.mockRestore();}
  });

  it.each([401,403])('clears a loaded reviewer case without a pending submission after queue denial %s',status=>{
    Object.assign(queueState,{status:200,reviewer:true});
    const loaded=renderToStaticMarkup(<ModerationScreen token="test-reviewer-access" initialCase="test-reviewer-case"/>);
    expect(loaded).toContain('Private test reviewer evidence');
    expect(loaded).toContain('saveDecision');
    effects.length=0;
    queueState.status=status;
    const html=renderToStaticMarkup(<ModerationScreen token="test-reviewer-access" initialCase="test-reviewer-case"/>);
    expect(html).not.toContain('Private test reviewer evidence');
    expect(html).not.toContain('saveDecision');
    expect(html).not.toContain('action');
    expect(html).toContain('submitReport');
    for(const effect of effects.splice(0))effect();
    queueState.reviewer=false;
    const party=renderToStaticMarkup(<ModerationScreen token="test-party-access" initialCase="test-party-case"/>);
    expect(party).toContain('submitAppeal');
    expect(party).toContain('submitReport');
  });

  it.each([401,403])('clears pending releases on queue denial %s and preserves party actions',status=>{
    queueState.status=status;retained.seed=true;
    const clear=vi.spyOn(Submissions.prototype,'clearReviewerSubmissions');
    try {
      const html=renderToStaticMarkup(<ModerationScreen token="test-party-access" initialCase="test-party-case"/>);
      expect(retained.operationId).not.toBe('');
      for(const reference of ['test-private-release-case',retained.operationId,'Private test release reason','pendingReleases','retryRelease'])expect(html).not.toContain(reference);
      expect(html).toContain('submitReport');
      expect(html).toContain('submitAppeal');
      for(const effect of effects.splice(0))effect();
      expect(clear).toHaveBeenCalled();
      expect((clear.mock.contexts[0] as unknown as Submissions).releases()).toEqual([]);
    } finally {clear.mockRestore();}
  });

  it.each(deniedQueues)('keeps reporting available with queue status $status and stale data $stale',state=>{
    Object.assign(queueState,state);
    const html=renderToStaticMarkup(<ModerationScreen token="test-party-access"/>);
    expect(html).toContain('Queue access denied');
    expect(html).toContain('targetKind');
    expect(html).toContain('test-listing');
    expect(html).toContain('category');
    expect(html).toContain('evidence');
    expect(html).toContain('submitReport');
    expect(html).toContain('caseReference');
    expect(html).toContain('openCase');
    expect(html).not.toMatch(/<button[^>]*disabled/);
    expect(html).not.toMatch(/<fieldset[^>]*disabled/);
    expect(html).not.toContain('Private test action');
    expect(html).not.toContain('test-private-case');
    expect(html).not.toContain('followUpReason');
    expect(html).not.toContain('confirmRelease');
    expect(html).not.toContain('previousPage');
    expect(html).not.toContain('nextPage');
    expect(html).not.toContain('total');
  });

  it.each(deniedQueues)('keeps party appeals available with queue status $status and stale data $stale',state=>{
    Object.assign(queueState,state);
    const html=renderToStaticMarkup(<ModerationScreen token="test-party-access" initialCase="test-party-case"/>);
    expect(html).toContain('Queue access denied');
    expect(html).toContain('test-party-case');
    expect(html).toContain('appealReason');
    expect(html).toContain('submitAppeal');
    expect(html).not.toMatch(/<button[^>]*disabled/);
    expect(html).not.toMatch(/<fieldset[^>]*disabled/);
    expect(html).toContain('submitReport');
    expect(html).not.toContain('saveDecision');
    expect(html).not.toContain('Private test action');
  });

  it.each(deniedQueues)('keeps reporting available when the selected case also denies access with queue status $status and stale data $stale',state=>{
    Object.assign(queueState,{...state,caseDenied:true});
    try {
      const html=renderToStaticMarkup(<ModerationScreen token="test-party-access" initialCase="test-party-case"/>);
      expect(html).toContain('submitReport');
      expect(html).toContain('openCase');
      expect(html).not.toContain('appealReason');
      expect(html).not.toContain('submitAppeal');
      expect(html).not.toContain('saveDecision');
      expect(html).not.toContain('Private test action');
    } finally {
      queueState.caseDenied=false;
    }
  });
});
