import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiError } from '../../../../web/lib/api/client';
import { MessagesPage } from '../../../../web/features/messages/view';
const state=vi.hoisted(()=>({locale:'en',data:undefined as unknown,error:null as unknown,pending:false}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/features/identity/session',()=>({useSession:()=>({access_fingerprint:'current-access'}),authenticatedRequest:vi.fn(),refreshSession:vi.fn(),signInHref:()=>'/account'}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({data:state.data,error:state.error,isError:!!state.error,isPending:state.pending,isFetching:false,refetch:vi.fn()})}));
vi.mock('@/lib/page-speed/arrival',()=>({AnswerArrival:({children}:{children:unknown})=>children}));
const row={id:'private-thread',kind:'listing',subject_id:'private-record',context:{role:'buyer',watch_title:'ساعة watch ⌚',counterpart:'private-counterpart'}};
describe('private conversation list',()=>{
  it('names each conversation by its watch and person, never by record numbers',()=>{
    state.error=null;state.pending=false;state.data={items:[row],total:1,next_cursor:null};
    for(const locale of ['en','ar']) {state.locale=locale;const html=renderToStaticMarkup(<MessagesPage/>);expect(html).toContain('ساعة watch ⌚');expect(html).toContain('private-counterpart');expect(html).not.toContain('private-record');}
  });
  it.each([401,403,404])('hides retained private rows after a denied refresh (%s)',status=>{
    for(const locale of ['en','ar']) {
      state.locale=locale;state.pending=false;state.error=new ApiError(status,'scope','');state.data={items:[row],total:1,next_cursor:10};
      const denied=renderToStaticMarkup(<MessagesPage/>);
      expect(denied).toContain(locale==='ar'?'الرسائل غير متاحة لهذا الحساب':'Messages are not available for this account');
      expect(denied).not.toContain('private-counterpart');expect(denied).not.toContain('private-thread');
    }
  });
  it('renders honest initial loading and empty recovery',()=>{
    state.locale='en';state.error=null;state.data=undefined;state.pending=true;expect(renderToStaticMarkup(<MessagesPage/>)).toContain('aria-busy="true"');
    state.pending=false;state.data={items:[],total:0,next_cursor:null};expect(renderToStaticMarkup(<MessagesPage/>)).toContain('No messages yet');
  });
  it('renders unavailable recovery without invented rows',()=>{
    state.locale='ar';state.data=undefined;state.pending=false;state.error=new Error('unavailable');const html=renderToStaticMarkup(<MessagesPage/>);expect(html).toContain('الرسائل غير متاحة');expect(html).not.toContain('private-counterpart');
  });
});
