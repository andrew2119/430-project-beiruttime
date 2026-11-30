import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
const language=vi.hoisted(()=>({value:'en'}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>language.value}));
vi.mock('@/features/identity/session',()=>({authenticatedRequest:async()=>null}));
import { ReviewForm } from './form';
import { PublicReviews } from './public';
const purchase={purchase_id:'purchase-1',watch_id:'watch-1',organization_id:null,seller_id:'seller-1',released_at:'2026-11-20T10:00:00Z',source_revision:1,quote_revision:1,policy_revision:1};
describe('transaction review states',()=>{
  it.each(['en','ar'])('offers one rating without claiming it was saved in %s',locale=>{
    language.value=locale;
    const html=renderToStaticMarkup(<ReviewForm purchase={purchase} actor="buyer-1" transport={async()=>'pending'} onSend={()=>{}} onReload={()=>{}}/>);
    expect(html).toContain('review-text-purchase-1');
    expect(html).toContain(locale==='ar'?'أرسل التقييم':'Send review');
    expect(html).not.toContain(locale==='ar'?'حُفظ تقييمك':'Your review is saved');
    expect(html).not.toContain('role="alert"');
  });
  it('says there are no reviews without inventing an average',()=>{
    language.value='en';
    const html=renderToStaticMarkup(<PublicReviews data={{items:[],total:0,average:null,distribution:[0,0,0,0,0],page:1,next_page:null}} onPage={()=>{}}/>);
    expect(html).toContain('No reviews yet');expect(html).not.toContain('Average rating');expect(html).not.toContain('Next');
  });
  it('uses server totals and real pagination with mixed text',()=>{
    language.value='en';
    const html=renderToStaticMarkup(<PublicReviews data={{items:[{review_ref:'public-review-1',rating:1,text:'طويل mixed 🕰️',reply:null}],total:1000,average:1,distribution:[1000,0,0,0,0],page:2,next_page:3}} onPage={()=>{}}/>);
    expect(html).toContain('1,000');expect(html).toContain('طويل mixed 🕰️');expect(html).toContain('Next');
    expect(html).not.toContain('Report review');
  });
});
