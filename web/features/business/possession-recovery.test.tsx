import type { ReactElement, ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
type Read = {data: unknown; isError: boolean; isPending: boolean; error: unknown; refetch: () => Promise<unknown>};
const state = vi.hoisted(() => ({slots: [] as unknown[], index: 0, reads: {} as Record<string, Read>,
  calls: {} as Record<string, {queryFn: () => unknown; enabled?: boolean}>, request: vi.fn(), authenticated: vi.fn()}));
vi.mock('react', async original => ({...await original<typeof import('react')>(),
  useEffect: () => {},
  useState: (initial: unknown) => { const index=state.index++; if (!(index in state.slots)) state.slots[index]=initial;
    return [state.slots[index], (next: unknown) => {state.slots[index]=typeof next==='function'?next(state.slots[index]):next;}]; },
}));
vi.mock('./reads', () => ({useBusinessRead: (options: {queryKey: string[]; queryFn: () => unknown; enabled?: boolean}) => {
  state.calls[options.queryKey[1]] = options;
  return options.enabled === false ? {data: undefined, isError: false, isPending: true, error: null, refetch: vi.fn()} : state.reads[options.queryKey[1]];
}}));
vi.mock('./transport', () => ({businessRequest: state.request, businessFile: vi.fn()}));
vi.mock('@/features/identity/session', () => ({authenticatedRequest: state.authenticated, useSession: () => ({principal: {actor: {subject_id: 'test-operator'}}, access_token: 'memory'})}));
vi.mock('@/shell/access-context', () => ({useAccessContext: () => ({fingerprint:'test-access'})}));
vi.mock('@/shell/locale-context', () => ({useLocale: () => 'en'}));
import { ApiError } from '@/lib/api/client';
import { ListingPossession, PossessionReviewControls } from './possession';
import en from './en.json';
import ar from './ar.json';
function elements(node: ReactNode): ReactElement<Record<string,unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node!=='object' || !('props' in node)) return [];
  const element=node as ReactElement<Record<string,unknown>>;
  return [element,...elements(element.props.children as ReactNode)];
}
const words=(tree: ReactElement<Record<string,unknown>>[]) => tree.flatMap(node => [node.props.children].flat().filter(value => typeof value==='string'));
const render=()=>{state.index=0;return elements(ListingPossession());};
const read=(data: unknown): Read => ({data, isError: false, isPending: false, error: null, refetch: vi.fn(async () => ({}))});
const waiting={listing_id:'test-listing',watch_id:'test-watch',listing_revision:3,revision:2,seller_id:'test-seller',seller_name:'Test Seller',
  reviewer_id:null,reviewer_name:null,waiting_since:'2026-11-17T10:00:00Z'};
const review={...waiting,state:'pending',assignment_revision:0,expires_at:null,submitted_at:'2026-11-17T10:00:00Z',reason:null,
  pending_reason:'possession_review_required',next_actor:'operator',next_review_at:'2026-11-18T10:00:00Z',can_issue:false,can_submit:false,
  can_assign:true,can_assign_self:true,can_decide:false,evidence_available:false};
beforeEach(()=>{state.slots=[];state.calls={};state.request.mockReset();state.authenticated.mockReset();
  state.reads={'possession-queue':read({items:[waiting],total:1,page:1,page_size:25}),
    'possession-titles':read({items:[{id:'test-listing',revision:3,status:'draft',watch_id:'test-watch',brand:'Seiko',model:'5 Automatic',reference:'SNK-809'}]}),
    'possession-review':read(review),
    'review-choices':read({assigned:[],waiting:[],reviews:[],reviewers:[{reviewer_id:'test-reviewer',name:'Test Reviewer'}]})};});

it('lists a waiting listing by title and opens its review with the references filled in', async ()=>{
  let tree=render();
  expect(words(tree)).toEqual(expect.arrayContaining([en.possessionQueue,'Seiko 5 Automatic','SNK-809','Test Seller',en.notAssigned]));
  expect(tree.some(node=>node.type===PossessionReviewControls)).toBe(false);
  await state.calls['possession-queue']!.queryFn();
  expect(state.request).toHaveBeenCalledWith('/v1/listing-reviews?page=1&page_size=25');
  await state.calls['possession-titles']!.queryFn();
  expect(state.authenticated).toHaveBeenCalledWith('/api/web/v1/catalog/v1/operator/possession-listings?ids=test-listing');
  (tree.find(node=>node.props.children===en.open)!.props.onClick as ()=>void)();
  tree=render();
  await state.calls['possession-review']!.queryFn();
  expect(state.request).toHaveBeenLastCalledWith('/v1/listing-reviews/test-listing/review');
  expect(tree.find(node=>node.type===PossessionReviewControls)!.props.review).toBe(review);
  await state.calls['review-choices']!.queryFn();
  expect(state.request).toHaveBeenLastCalledWith('/v2/private-review-choices');
  expect(tree.find(node=>node.type===PossessionReviewControls)!.props.reviewers).toEqual([{reviewer_id:'test-reviewer',name:'Test Reviewer'}]);
});

it('shows no reference in place of a missing name', ()=>{
  state.reads['possession-queue']=read({items:[{...waiting,seller_name:null,reviewer_id:'test-reviewer'}],total:1,page:1,page_size:25});
  const shown=words(render());
  expect(shown).toContain(en.unnamedPerson);
  expect(shown).not.toContain('test-seller');expect(shown).not.toContain('test-reviewer');
});

it('says nothing is waiting when the list is empty', ()=>{
  state.reads['possession-queue']=read({items:[],total:0,page:1,page_size:25});
  expect(render().some(node=>node.props.text===en.noPossessionWaiting)).toBe(true);
});

it('keeps the rows openable when the titles cannot be read', ()=>{
  state.reads['possession-titles']={...read(undefined),isError:true,error:new ApiError(503,'catalog_unavailable','')};
  const tree=render();
  expect(words(tree)).toEqual(expect.arrayContaining([en.untitledListing,en.titlesUnavailable,'Test Seller']));
  expect(tree.some(node=>node.props.children===en.open)).toBe(true);
});

it.each([401,403])('clears the review on a review denial %i, retaining denial through timeout', status=>{
  render();state.slots[0]='test-listing';
  expect(render().some(node=>node.type===PossessionReviewControls)).toBe(true);
  state.reads['possession-review']={...read(undefined),isError:true,error:new ApiError(status,'denied','')};
  expect(render().some(node=>node.type===PossessionReviewControls)).toBe(false);
  state.reads['possession-review']={...read(undefined),isError:true,error:new TypeError('Unavailable')};
  expect(render().some(node=>node.type===PossessionReviewControls)).toBe(false);
});

it.each([401,403])('clears the review after an evidence denial %i', status=>{
  render();state.slots[0]='test-listing';
  const controls=render().find(node=>node.type===PossessionReviewControls)!;
  (controls.props.onDenied as (error:unknown)=>void)(new ApiError(status,'denied',''));
  expect(render().some(node=>node.type===PossessionReviewControls)).toBe(false);
});

it('writes the decision reason hint with Arabic digits in Arabic', ()=>{
  expect(ar.reasonHint).toBe('من ٥ إلى ٥٠٠ حرف.');
  expect(ar.reasonHint).not.toMatch(/[0-9]/);
});
