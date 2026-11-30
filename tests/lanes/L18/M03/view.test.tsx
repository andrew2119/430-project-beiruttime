import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
const state=vi.hoisted(()=>({locale:'en',signedIn:true,mode:'success',total:1000,composed:true,moderate:true,assigned:['private'] as string[],seedPrivate:false,seller:true,error:undefined as unknown,asker:undefined as boolean|undefined,unasked:false,hookIndex:0,clears:[] as unknown[],seeded:[] as number[],restore:'signed-out'}));
vi.mock('@/shell/foundation/path',()=>({usesFoundationShell:()=>state.composed}));
vi.mock('react',async importOriginal=>{
 const actual=await importOriginal<typeof import('react')>();
 return {...actual,useState:(initial:unknown)=>{
  const index=++state.hookIndex;
  const held={id:'private',question:'restricted evidence',answer:null,seller:'seller',revision:1,state:'held',reports:[{reason:'restricted report',created_at:''}],appeals:[]};
  const seed=state.seedPrivate&&(index===10||index===13);
  const [value,setValue]=actual.useState(seed?held:initial);
  if(seed)state.seeded.push(index);
  return [value,(next:unknown)=>{if(state.seedPrivate)state.clears.push([index,next]);setValue(next);}];
 }};

});
vi.mock('@/shell/locale-context',()=>({useLocale:()=>state.locale}));
vi.mock('@/features/identity/session',()=>({useSession:()=>state.signedIn?{access_fingerprint:'current',principal:{actor:{organization_id:null}}}:null,useSessionState:()=>state.signedIn?'authenticated':state.restore,refreshSession:vi.fn(),authenticatedRequest:vi.fn(),signInHref:()=>'/login'}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>({isPending:state.mode==='loading',isError:state.mode==='error',error:state.mode==='error'?state.error:null,refetch:vi.fn(),data:state.mode==='success'?{items:Array.from({length:state.total===0?0:20},(_,i)=>({id:`question-${i}`,question:`${'الساعة ABC 😀 '.repeat(30)}item ${i}.`,answer:i?'Yes نعم':null,seller:'seller',revision:1})),page:0,total:state.total,watch_id:'watch',source_revision:1,can_ask:state.unasked?undefined:state.asker??!state.seller,can_answer:state.seller,can_moderate:state.moderate,assigned_question_ids:state.assigned,unlisted:[]}:undefined})}));
import ListingQuestionsPage, {Questions} from '../../../../web/features/listing-questions/view';
import { copy } from '../../../../web/features/listing-questions/copy';
import { ApiError } from '../../../../web/lib/api/client';
import identityEn from '../../../../web/features/identity/en.json';
import identityAr from '../../../../web/features/identity/ar.json';
const outage=[copy.en.unavailable,copy.en.loadFailed,copy.en.composition,copy.ar.unavailable,copy.ar.loadFailed,copy.ar.composition];
const render=()=>renderToStaticMarkup(<ListingQuestionsPage initialListing="listing"/>);
describe('Listing questions page',()=>{
 beforeEach(()=>{state.locale='en';state.signedIn=true;state.mode='success';state.total=1000;state.composed=true;state.moderate=true;state.assigned=['private'];state.seedPrivate=false;state.seller=true;state.asker=undefined;state.unasked=false;state.error=undefined;state.restore='signed-out';state.hookIndex=0;state.clears=[];state.seeded=[];});
 for(const locale of ['en','ar']) it(`renders canonical controls and server total in ${locale}`,()=>{
  state.locale=locale;
  const html=render();
  expect(html).toContain('bt-page-header');
  expect(html).toContain(copy[locale as 'en'|'ar'].title);
  expect(html).toContain(`href="/${locale}/watches/listing"`);
  expect(html).toContain('item 19.');expect(html).not.toContain('item 20.');
  expect(html).toContain(locale==='ar'?'١٬٠٠٠':'1,000');
  expect(html).toContain('dir="auto"');expect(html).not.toContain('<main');
 });
 for(const locale of ['en','ar']) it(`shows a plain empty state to buyers and to the seller in ${locale}`,()=>{
  state.locale=locale;state.total=0;state.seller=false;const t=copy[locale as 'en'|'ar'];
  let html=render();expect(html).toContain(t.empty);expect(html).toContain(t.emptyBody);expect(html).toContain(t.question);
  expect(html).toContain(t.askHint);
  state.seller=true;html=render();expect(html).toContain(t.emptySeller);expect(html).not.toContain(t.emptyBody);expect(html).not.toContain(t.askHint);expect(html).not.toContain(t.send);
  for(const text of outage)expect(html).not.toContain(text);
 });
 for(const locale of ['en','ar']) it(`offers no form to an account the service does not let ask in ${locale}`,()=>{
  state.locale=locale;state.seller=false;state.asker=false;const t=copy[locale as 'en'|'ar'];
  const html=render();expect(html).toContain(t.askPersonal);expect(html).not.toContain(t.askHint);expect(html).not.toContain(t.send);
 });
 for(const locale of ['en','ar']) it(`asks visitors to sign in and shows no questions in ${locale}`,()=>{
  state.locale=locale;state.signedIn=false;const t=copy[locale as 'en'|'ar'],wall=locale==='ar'?identityAr:identityEn;const html=render();
  expect(html).toContain(wall.wallTitle);expect(html).toContain(wall.wallQuestions);expect(html).toContain('href="/login"');
  expect(html).not.toContain('item 0.');expect(html).not.toContain(t.question);expect(html).not.toContain(t.listTitle);
  for(const text of outage)expect(html).not.toContain(text);
 });
 for(const locale of ['en','ar']) it(`waits for the session, then offers a retry, before asking anyone to sign in in ${locale}`,()=>{
  state.locale=locale;state.signedIn=false;const t=copy[locale as 'en'|'ar'],wall=locale==='ar'?identityAr:identityEn;
  state.restore='restoring';let html=render();expect(html).toContain(t.loading);expect(html).not.toContain(wall.wallQuestions);
  state.restore='unavailable';html=render();expect(html).toContain(t.loadFailed);expect(html).toContain(t.retry);expect(html).not.toContain(wall.wallQuestions);
 });
 for(const locale of ['en','ar']) it(`sends a visitor with no chosen watch to the watches in ${locale}`,()=>{
  state.locale=locale;const t=copy[locale as 'en'|'ar'];const html=renderToStaticMarkup(<ListingQuestionsPage/>);
  expect(html).toContain(t.pick);expect(html).toContain(`href="/${locale}/watches"`);
  expect(html).not.toContain('item 0.');expect(html).not.toContain(t.question);
 });
 for(const locale of ['en','ar']) it(`shows a listing that is not open for questions plainly in ${locale}`,()=>{
  state.locale=locale;state.mode='error';const t=copy[locale as 'en'|'ar'];
  for(const [status,code] of [[404,'not_found'],[422,'invalid'],[403,'denied']] as const){
   state.error=new ApiError(status,code,'read-1');const html=render();
   expect(html).toContain(t.closed);expect(html).toContain(t.closedBody);expect(html).not.toContain(t.loadFailed);
   for(const text of outage)expect(html).not.toContain(text);
  }
 });
 for(const locale of ['en','ar']) it(`tells an account outside buyers and sellers that questions are not open to it in ${locale}`,()=>{
  state.locale=locale;state.mode='error';state.error=new ApiError(403,'forbidden','read-1');const t=copy[locale as 'en'|'ar'];const html=render();
  expect(html).toContain(t.notOpen);expect(html).toContain(t.notOpenBody);expect(html).not.toContain(t.closed);
  for(const text of outage)expect(html).not.toContain(text);
 });
 for(const locale of ['en','ar']) it(`asks an expired session to sign in again in ${locale}`,()=>{
  state.locale=locale;state.mode='error';state.error=new ApiError(401,'unauthorized','read-1');const t=copy[locale as 'en'|'ar'];const html=render();
  expect(html).toContain(t.signedOut);expect(html).toContain('href="/login"');expect(html).not.toContain(t.loadFailed);
  for(const text of outage)expect(html).not.toContain(text);
 });
 for(const locale of ['en','ar']) it(`offers a retry when questions could not be loaded in ${locale}`,()=>{
  state.locale=locale;state.mode='error';state.error=new ApiError(503,'unavailable','read-1');const t=copy[locale as 'en'|'ar'];const html=render();
  expect(html).toContain(t.loadFailed);expect(html).toContain(t.retry);expect(html).not.toContain(t.closed);
  expect(html).not.toContain(t.denied);
 });
 it('draws no ask form and no refusal to ask until the service says whether this account may ask',()=>{
  state.seller=false;state.unasked=true;
  let html=render();expect(html).not.toContain(copy.en.askPersonal);expect(html).not.toContain(copy.en.send);
  state.total=0;html=render();expect(html).toContain(copy.en.empty);
  expect(html).not.toContain(copy.en.emptyBody);expect(html).not.toContain(copy.en.askPersonal);
 });
 it('retains private review while current permission allows it',()=>{
  state.seedPrivate=true;
  renderToStaticMarkup(<Questions listing="listing" signedIn/>);
  expect(state.seeded).toEqual([10,13]);expect(state.clears).toEqual([]);
 });
 it('clears retained private review when reassigned to another question',()=>{
  state.assigned=['another'];state.seedPrivate=true;
  const html=renderToStaticMarkup(<Questions listing="listing" signedIn/>);
  expect(html).not.toContain('restricted evidence');expect(html).not.toContain('restricted report');
  expect(state.clears).toEqual([[13,null],[10,null],[3,'']]);
 });
 it('clears retained private review when moderation is revoked',()=>{
  state.moderate=false;state.seedPrivate=true;
  const html=renderToStaticMarkup(<Questions listing="listing" signedIn/>);
  expect(html).not.toContain('restricted evidence');expect(html).not.toContain('restricted report');
  expect(state.seeded).toEqual([10,13]);
  expect(state.clears).toEqual([[13,null],[10,null],[3,'']]);
 });
});
