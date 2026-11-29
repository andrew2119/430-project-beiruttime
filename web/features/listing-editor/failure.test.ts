import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/lib/api/client';
vi.mock('next/navigation',()=>({usePathname:()=>'/en/seller/listings/sample',useSearchParams:()=>new URLSearchParams()}));
import { Failure } from './components';
import { copy } from './copy';
function render(locale:'en'|'ar',status:number,code:string){return renderToStaticMarkup(createElement(Failure,{locale,t:copy(locale),error:new ApiError(status,code,''),retry:()=>{}}));}
describe('published revision failure copy',()=>{
  it.each(['en','ar'] as const)('explains a denied publication/commitment guard in %s',locale=>{
    const t=copy(locale),html=render(locale,409,'listing_frozen');
    expect(html).toContain(t.revisionBlocked);expect(html).toContain(t.errorTitle);expect(html).not.toContain(t.editPending);
  });
  it.each(['en','ar'] as const)('does not claim no source change after uncertain finalization in %s',locale=>{
    const t=copy(locale),html=render(locale,503,'edit_pending');
    expect(html).toContain(t.editPending);expect(html).not.toContain(t.revisionBlocked);
  });
  it('distinguishes sale-method conversion from a temporary dependency failure',()=>{
    expect(render('en',409,'sale_mode_frozen')).toContain(copy('en').saleModeFrozen);
  });
});

it.each(['en','ar'] as const)('explains listing-specific review recovery in %s', locale => {
  expect(render(locale,503,'publication_review_pending')).toContain(copy(locale).publicationReviewPending);
  expect(render(locale,409,'publication_review_denied')).toContain(copy(locale).publicationReviewDenied);
});

it.each(['en','ar'] as const)('keeps published revision recovery honest in %s', locale => {
  for (const [code,message] of [['publication_review_pending',copy(locale).revisionReviewPending],['publication_review_denied',copy(locale).revisionReviewDenied]]) {
    const html = renderToStaticMarkup(createElement(Failure,{locale,t:copy(locale),revision:true,error:new ApiError(503,code,'')}));
    expect(html).toContain(message);
    expect(html).not.toContain(copy(locale).publicationReviewPending);
  }
});

const waiting = (actor: string, reason: string) => new ApiError(409, 'publication_review_pending', '', {
  subject_id: '00000000-0000-4000-8000-000000000001', revision: 1,
  pending_reason: reason, next_actor: actor, next_review_at: '2026-11-17T12:00:00Z',
});

it.each(['en','ar'] as const)('says the seller acts next on a listing waiting for possession proof in %s', locale => {
  const t = copy(locale), html = renderToStaticMarkup(createElement(Failure,{locale,t,error:waiting('seller','possession_proof_required'),retry:()=>{}}));
  expect(html).toContain(t.waitingTitle);
  expect(html).toContain(t.waitingForSeller);
  expect(html).toContain(t.startPossessionProof);
  expect(html).toContain(`/${locale}/seller/verification?listing=00000000-0000-4000-8000-000000000001#possession`);
  // The seller is the next actor, so checking again would change nothing: the proof is the only action.
  for (const stale of [t.errorTitle, t.retry, t.checkAgain, t.publicationReviewPending]) expect(html).not.toContain(stale);
});

it.each(['en','ar'] as const)('says who reviews next and when in %s', locale => {
  const t = copy(locale);
  const time = new Date('2026-11-17T12:00:00Z').toLocaleString(locale, {timeZone:'Asia/Beirut', dateStyle:'medium', timeStyle:'short'});
  for (const [actor, step] of [['operator', t.waitingForAssignment], ['assigned_reviewer', t.waitingForReviewer]]) {
    const html = renderToStaticMarkup(createElement(Failure,{locale,t,error:waiting(actor,'possession_review_required')}));
    expect(html).toContain(step);
    expect(html).toContain(t.waitingExpected.replace('{time}', time));
    expect(html).not.toContain(t.startPossessionProof);
    expect(html).not.toContain(t.errorTitle);
  }
  const revision = renderToStaticMarkup(createElement(Failure,{locale,t,revision:true,error:waiting('operator','duplicate_stock_review_required')}));
  expect(revision).toContain(t.waitingRevisionVisible);
  expect(revision).toContain(t.waitingForStockReview);
  expect(revision).toContain(t.waitingStockTitle);
  expect(revision).not.toContain(t.waitingTitle);
});

it.each(['en','ar'] as const)('asks a person in two selling businesses which one they sell for in %s', locale => {
  const t = copy(locale), first = '00000000-0000-4000-8000-00000000000a', second = '00000000-0000-4000-8000-00000000000b';
  const error = new ApiError(409, 'seller_scope_required', '', {organizations: [first, second]});
  const html = renderToStaticMarkup(createElement(Failure,{locale,t,error,retry:()=>{}}));
  expect(html).toContain(t.sellerScopeTitle);
  expect(html).toContain(t.sellerScopeRequired);
  // The business is picked by name in "Selling as"; a raw id never reaches the page.
  for (const business of [first, second]) expect(html).not.toContain(business);
  for (const stale of [t.errorTitle, t.error, t.retry]) expect(html).not.toContain(stale);
});
