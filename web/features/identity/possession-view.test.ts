import { beforeEach, expect, it, vi } from 'vitest';
import type { ReactElement } from 'react';
const state=vi.hoisted(()=>({search:'?listing=test-listing',slots:[] as unknown[],cursor:0,invoke:vi.fn(),effects:[] as (()=>unknown)[]}));
vi.mock('react',async()=>({...(await vi.importActual('react')),
  useEffect:(effect:()=>unknown)=>{state.effects.push(effect);},
  useState:(initial:unknown)=>{const index=state.cursor++;if(!(index in state.slots))state.slots[index]=initial;return [state.slots[index],(value:unknown)=>{state.slots[index]=value;}];},
  useRef:(initial:unknown)=>{const index=state.cursor++;if(!(index in state.slots))state.slots[index]={current:initial};return state.slots[index];}}));
vi.mock('next/navigation',()=>({useSearchParams:()=>new URLSearchParams(state.search)}));
vi.mock('./session',()=>({authenticatedRequest:state.invoke}));
vi.mock('./shared',()=>({useIdentityCopy:()=>({locale:'en',t:new Proxy({},{get:(_target,key)=>String(key)})}),ErrorNotice:()=>null}));
import { PossessionForm, POSSESSION_PHOTO_MAX } from './possession-view';
import { ApiError } from '@/lib/api/client';
type Node=ReactElement<Record<string,unknown>>;
function nodes(value:unknown):Node[]{if(Array.isArray(value))return value.flatMap(nodes);if(!value||typeof value!=='object'||!('props' in value))return [];const node=value as Node;const items=Array.isArray(node.props.items)?(node.props.items as {label?:unknown;value?:unknown}[]).flatMap(item=>[item.label,item.value]):[];return [node,...nodes(node.props.children),...nodes(items)];}
function render(){state.cursor=0;state.effects=[];return nodes(PossessionForm({fingerprint:'test-access'}));}
const text=(tree:Node[])=>tree.flatMap(node=>typeof node.props.children==='string'?[node.props.children]:[]);
const step=(value:Record<string,unknown>={})=>({listing_id:'test-listing',watch_id:'test-watch',listing_revision:1,state:'required',revision:0,
  assignment_revision:0,expires_at:null,submitted_at:null,reason:null,pending_reason:'possession_proof_required',next_actor:'seller',
  next_review_at:null,can_issue:true,can_submit:false,...value});
const store=new Map<string,string>();
beforeEach(()=>{state.slots=[];state.cursor=0;state.effects=[];state.invoke.mockReset();store.clear();
  vi.stubGlobal('sessionStorage',{getItem:(key:string)=>store.get(key)??null,setItem:(key:string,value:string)=>{store.set(key,value);},removeItem:(key:string)=>{store.delete(key);}});
  vi.stubGlobal('crypto',{randomUUID:()=>'test-operation-key'});});
const settle=()=>new Promise(resolve=>setTimeout(resolve,0));
async function opened(){render();state.effects[0]!();await settle();return render();}

it('the seller reads the possession step of the listing they opened from the publish step',async()=>{
  state.invoke.mockResolvedValueOnce(step());
  const tree=await opened();
  expect(state.invoke).toHaveBeenCalledWith('/api/web/v1/identity/v1/listing-reviews/test-listing',{accessFingerprint:'test-access'});
  expect(tree.find(node=>'onValueChange' in node.props)!.props.value).toBe('test-listing');
  expect(tree.some(node=>node.props.title==='noListingProof')).toBe(true);
  expect(tree.some(node=>node.props.id==='possession')).toBe(true);
});

it.each([404,503])('says this step is not available yet on %s instead of blaming the fields',async status=>{
  state.invoke.mockRejectedValueOnce(new ApiError(status,status===404?'not_found':'identity_unavailable',''));
  const tree=await opened();
  expect(text(tree)).toContain('stepUnavailable');
});

it('requests a code and submits the photo with that code to the listing review',async()=>{
  state.invoke.mockResolvedValueOnce(step())
    .mockResolvedValueOnce({revision:1,state:'issued',assignment_revision:0,challenge_id:'test-challenge',code:'123456'})
    .mockResolvedValueOnce(step({state:'issued',revision:1,can_issue:false,can_submit:true,expires_at:'2026-01-02T00:00:00Z'}))
    .mockResolvedValueOnce({revision:2,state:'pending',assignment_revision:0})
    .mockResolvedValueOnce(step({state:'pending',revision:2,can_issue:false,pending_reason:'possession_review_required',next_actor:'operator'}));
  let tree=await opened();
  (tree.find(node=>node.props.children==='issueProof')!.props.onClick as ()=>void)();
  await settle();
  expect(state.invoke.mock.calls[1]).toEqual(['/api/web/v1/identity/v1/listing-reviews/test-listing/challenges',{accessFingerprint:'test-access',method:'POST',
    headers:{'Content-Type':'application/json','Idempotency-Key':'test-operation-key'},body:JSON.stringify({revision:0})}]);
  tree=render();
  expect(text(tree)).toContain('123456');
  const photo={size:4,arrayBuffer:async()=>new Uint8Array([137,80,78,71]).buffer};
  const input=tree.find(node=>node.props.type==='file')!;
  (input.props.ref as {current:unknown}).current={files:[photo],value:'photo.png'};
  for(const box of tree.filter(node=>'onCheckedChange' in node.props)) (box.props.onCheckedChange as (value:boolean)=>void)(true);
  tree=render();
  (tree.find(node=>'onSubmit' in node.props)!.props.onSubmit as (event:unknown)=>void)({preventDefault(){}});
  await settle();
  const [path,init]=state.invoke.mock.calls[3] as [string,{body:string}];
  expect(path).toBe('/api/web/v1/identity/v1/listing-reviews/test-listing/submissions');
  expect(JSON.parse(init.body)).toEqual({revision:1,challenge_id:'test-challenge',code:'123456',photo_base64:'iVBORw=='});
  expect(text(render())).toContain('proof_pending');
  expect(store.size).toBe(0);
});

it('keeps the requested code across a reload of the page',async()=>{
  store.set('beirut-time.possession-code:test-listing',JSON.stringify({challenge_id:'test-challenge',code:'654321',revision:1}));
  state.invoke.mockResolvedValueOnce(step({state:'issued',revision:1,can_issue:false,can_submit:true}));
  expect(text(await opened())).toContain('654321');
});

it('refuses a photo above the limit before sending it',async()=>{
  store.set('beirut-time.possession-code:test-listing',JSON.stringify({challenge_id:'test-challenge',code:'654321',revision:1}));
  state.invoke.mockResolvedValueOnce(step({state:'issued',revision:1,can_issue:false,can_submit:true}));
  let tree=await opened();
  (tree.find(node=>node.props.type==='file')!.props.ref as {current:unknown}).current={files:[{size:POSSESSION_PHOTO_MAX+1}]};
  for(const box of tree.filter(node=>'onCheckedChange' in node.props)) (box.props.onCheckedChange as (value:boolean)=>void)(true);
  tree=render();
  (tree.find(node=>'onSubmit' in node.props)!.props.onSubmit as (event:unknown)=>void)({preventDefault(){}});
  await settle();
  expect(state.invoke).toHaveBeenCalledOnce();
});
