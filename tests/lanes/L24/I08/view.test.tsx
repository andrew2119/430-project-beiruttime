import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { emptyFilters, periodRange, queryFrom } from '../../../../web/features/audit-references/filters';
import { copy } from '../../../../web/features/audit-references/copy';
const current=vi.hoisted(()=>({locale:'en' as 'en'|'ar',session:null as unknown,state:'signed-out',result:{} as unknown}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>current.locale}));
vi.mock('@/features/identity/session',()=>({useSession:()=>current.session,useSessionState:()=>current.state,refreshSession:vi.fn(),authenticatedRequest:vi.fn()}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:()=>current.result}));
vi.mock('@/lib/page-speed/arrival',()=>({AnswerArrival:({children}:{children:React.ReactNode})=>children}));
import { ApiError } from '../../../../web/lib/api/client';
import AuditScreen, { AuditReadBoundary, ChangeFacts, SourcePanel, readerAccess } from '../../../../web/features/audit-references/screen';
const fixture=JSON.parse(readFileSync(new URL('../../../../packages/contracts-comms/audit-references/fixtures.json',import.meta.url),'utf8'));
const draft={...emptyFilters,organization:fixture.query.organization_id,operation:fixture.query.operation_id,after:fixture.query.after,before:fixture.query.before};
const other='30000000-0000-4000-8000-000000000001', read='audit.references.read';
// A current principal as identity answers it: platform permissions, memberships and per-business grants.
function principal({roles=['operator'],permissions=[] as string[],selected=null as string|null,organizations=[] as string[],grants=[] as string[]}={}) {
  return {actor:{subject_id:'40000000-0000-4000-8000-000000000001',organization_id:selected,session_id:'sample-session'},roles,permissions,organizations,
    organization_grants:grants.map(organization_id=>({organization_id,roles:['operator'],permissions:[read]}))};
}
const signIn=(value:ReturnType<typeof principal>)=>{current.session={access_fingerprint:'current',principal:value};};

describe('private audit filters and bilingual states',()=>{
  it('declares the private feature page with the exact page-table fields',()=>{
    const declaration=JSON.parse(readFileSync(new URL('../../../../web/features/audit-references/delivery-contract.json',import.meta.url),'utf8'));
    expect(Object.keys(declaration).sort()).toEqual(['route','file','view','kind','reason','content','read','proof'].sort());
    expect(declaration).toMatchObject({route:'/operations/audit',file:'web/app/(audit-references)/operations/audit/page.tsx',view:'web/features/audit-references/screen.tsx',kind:'reads',content:'[data-page-answer]',read:'audit-references.v1',proof:'owed'});
    expect(declaration.reason.length).toBeGreaterThan(0);
  });
  it('keeps exact references and filters across language reads',()=>{
    const value={...draft,actor:fixture.success.items[0].actor_id,outcome:'accepted'};
    const english=queryFrom(value);current.locale='ar';const arabic=queryFrom(value);
    expect(arabic).toEqual(english);expect(value.actor).toBe(fixture.success.items[0].actor_id);
    expect(Object.keys(copy.en).sort()).toEqual(Object.keys(copy.ar).sort());
  });
  it.each([
    {before:draft.after},{before:'2026-12-03T00:00:00Z'},{after:'2026-11-01T01:00:00+01:00'},
    {actor:'private text'},{operation:''},{outcome:'approved'},
  ])('rejects invalid or unbounded filters %j',change=>{expect(queryFrom({...draft,...change})).toBeNull();});
  // Beirut keeps UTC+2 in winter and UTC+3 in summer; in 2026 the clocks change at midnight on 29 March and 25 October.
  it.each([
    ['a winter day','2026-11-29','2026-11-29','2026-11-28T22:00:00Z','2026-11-29T22:00:00Z'],
    ['a summer day','2026-07-01','2026-07-01','2026-06-30T21:00:00Z','2026-07-01T21:00:00Z'],
    ['the day the clocks go forward','2026-03-29','2026-03-29','2026-03-28T22:00:00Z','2026-03-29T21:00:00Z'],
    ['the days around the clocks going back','2026-10-24','2026-10-25','2026-10-23T21:00:00Z','2026-10-25T22:00:00Z'],
    ['thirty days with the longer one','2026-10-01','2026-10-30','2026-09-30T21:00:00Z','2026-10-30T22:00:00Z'],
  ])('reads %s as whole Beirut days',(_name,from,to,after,before)=>{
    const range=periodRange('dates',{from,to},0);
    expect(range).toEqual({after,before});
    expect(queryFrom({...draft,...range!})).not.toBeNull();
  });
  it.each([
    ['',''],['2026-11-02','2026-11-01'],['2026-10-01','2026-10-31'],['2026-02-30','2026-03-01'],
  ])('refuses the dates %s to %s',(from,to)=>{expect(periodRange('dates',{from,to},0)).toBeNull();});
  it.each([
    ['day','2026-11-29T01:00:00.500Z'],['week','2026-11-23T01:00:00.500Z'],['month','2026-10-31T01:00:00.500Z'],
  ] as const)('reads the last %s up to the press',(period,after)=>{
    const range=periodRange(period,{from:'',to:''},Date.parse('2026-11-30T01:00:00.500Z'));
    expect(range).toEqual({after,before:'2026-11-30T01:00:00.500Z'});
    expect(queryFrom({...draft,...range!})).not.toBeNull();
  });
  for(const locale of ['en','ar'] as const){
    it(`${locale}: denies ordinary users without private rows`,()=>{
      current.locale=locale;signIn(principal({roles:['buyer'],selected:draft.organization}));
      const html=renderToStaticMarkup(<AuditScreen/>);
      expect(html).toContain(copy[locale].noAccess);expect(html).not.toContain(fixture.success.items[0].operation_id);
      expect(html).not.toContain(copy[locale].openDesk);
    });
    it(`${locale}: shows a one-business reader that business by name`,()=>{
      current.locale=locale;signIn(principal({selected:draft.organization,organizations:[draft.organization],grants:[draft.organization]}));
      current.result={isPending:false,isError:false,data:[{id:draft.organization,public_name:'Cedar Hours'}],refetch:vi.fn()};
      const html=renderToStaticMarkup(<AuditScreen/>);
      expect(html).toContain('Cedar Hours');expect(html).not.toContain(draft.organization);
      expect(html).toContain(copy[locale].period);expect(html).toContain(copy[locale].outcome);expect(html).toContain(copy[locale].search);
      expect(html.match(/<input/g)).toHaveLength(4);
      expect(html).not.toContain('<main');
    });
    it(`${locale}: a platform reader chooses the business by its public name`,()=>{
      current.locale=locale;signIn(principal({permissions:[read],selected:draft.organization}));
      current.result={isPending:false,isError:false,data:[{id:draft.organization,public_name:'Cedar Hours'},{id:other,public_name:'Harbour Time'}],refetch:vi.fn()};
      const html=renderToStaticMarkup(<AuditScreen/>);
      expect(html).toContain(copy[locale].business);expect(html).toContain(copy[locale].businessHint);expect(html).toContain('Cedar Hours');
      expect(html).not.toContain(copy[locale].noAccess);expect(html.match(/<input/g)).toHaveLength(3);
    });
    it(`${locale}: a platform reader waits for the business list without a choice`,()=>{
      current.locale=locale;signIn(principal({permissions:[read]}));
      current.result={isPending:true,isError:false,data:undefined,refetch:vi.fn()};
      const html=renderToStaticMarkup(<AuditScreen/>);
      expect(html).toContain(copy[locale].businessesLoading);expect(html).toContain(copy[locale].chooseBusiness);expect(html).toMatch(/<button[^>]*disabled=""[^>]*role="combobox"/);
    });
    it(`${locale}: a platform reader sees the business list failure with a retry`,()=>{
      current.locale=locale;signIn(principal({permissions:[read]}));
      current.result={isPending:false,isError:true,error:new ApiError(503,'unavailable',''),data:undefined,refetch:vi.fn()};
      const html=renderToStaticMarkup(<AuditScreen/>);
      expect(html).toContain(copy[locale].businessesUnavailable);expect(html).toContain(`>${copy[locale].retry}<`);
    });
    it(`${locale}: a reader acting for one business is shown no reference in place of its name when the list fails`,()=>{
      current.locale=locale;signIn(principal({selected:draft.organization,organizations:[draft.organization,other],grants:[draft.organization,other]}));
      current.result={isPending:false,isError:true,error:new ApiError(503,'unavailable',''),data:undefined,refetch:vi.fn()};
      const html=renderToStaticMarkup(<AuditScreen/>);
      expect(html).toContain(`value="${copy[locale].unnamed}"`);expect(html).not.toContain(draft.organization);
    });
    it(`${locale}: a reader granted several businesses can still choose when the list fails`,()=>{
      current.locale=locale;signIn(principal({organizations:[draft.organization,other],grants:[draft.organization,other]}));
      current.result={isPending:false,isError:true,error:new ApiError(503,'unavailable',''),data:undefined,refetch:vi.fn()};
      const html=renderToStaticMarkup(<AuditScreen/>);
      expect(html).toContain(copy[locale].chooseBusiness);expect(html).not.toContain(draft.organization);
      expect(html).not.toContain(copy[locale].businessesUnavailable);expect(html).not.toMatch(/<button[^>]*disabled=""[^>]*role="combobox"/);
    });
    it(`${locale}: a grant for a business the reader does not belong to is denied`,()=>{
      current.locale=locale;signIn(principal({grants:[draft.organization]}));
      const html=renderToStaticMarkup(<AuditScreen/>);
      expect(html).toContain(copy[locale].noAccess);expect(html).not.toContain(copy[locale].show);
      expect(html).toContain(copy[locale].openDesk);
    });
    it(`${locale}: lists changes in plain words, with references kept for the details`,()=>{
      current.locale=locale;current.result={isPending:false,isError:false,isFetching:false,data:{results:[{source:'trust',state:'ready',page:fixture.success}]},refetch:vi.fn()};
      const html=renderToStaticMarkup(<SourcePanel source="trust" initial={fixture.query} scope="current"/>);
      expect(html).toContain(copy[locale].details);expect(html).toContain(copy[locale].review_recorded);expect(html).toContain(copy[locale].outcomeAccepted);
      expect(html).not.toContain(fixture.success.items[0].reason_reference);expect(html).not.toContain(fixture.success.items[0].actor_id);expect(html).not.toContain('evidence');
    });
    it(`${locale}: keeps every reference of a change in its details`,()=>{
      current.locale=locale;
      const item=fixture.success.items[0], html=renderToStaticMarkup(<ChangeFacts item={item}/>);
      for(const reference of [item.operation_id,item.subject_id,item.actor_id,item.reason_reference])expect(html).toContain(reference);
      expect(html).toContain(copy[locale].missing);expect(html).not.toContain(copy[locale].nextActor);
    });
    it.each(['denied','stale','pending','unavailable','empty'] as const)(`${locale}: honest %s recovery`,state=>{
      current.locale=locale;current.result={isPending:false,isError:false,isFetching:false,data:{results:[{source:'trust',state,page:null}]},refetch:vi.fn()};
      const html=renderToStaticMarkup(<SourcePanel source="trust" initial={fixture.query} scope="current"/>);
      expect(html).toContain(copy[locale][state]);expect(html).not.toContain(fixture.success.items[0].operation_id);
    });
  }
  it.each([
    ['a buyer holding the permission',principal({roles:['buyer'],permissions:[read]}),{platform:false,businesses:[]}],
    ['a platform operator',principal({permissions:[read],selected:draft.organization}),{platform:true,businesses:[]}],
    ['an operator acting for one business',principal({selected:draft.organization,organizations:[draft.organization,other],grants:[draft.organization,other]}),{platform:false,businesses:[draft.organization]}],
    ['an operator with no business selected',principal({organizations:[draft.organization,other],grants:[draft.organization,other]}),{platform:false,businesses:[draft.organization,other]}],
    ['an operator granted a business it does not belong to',principal({organizations:[other],grants:[draft.organization]}),{platform:false,businesses:[]}],
  ])('reads the same access as every owner for %s',(_name,value,expected)=>{
    expect(readerAccess(value as never)).toEqual(expected);
  });
  it.each(['en','ar'] as const)('%s: composition failure has no ineffective retry',locale=>{
    const boundary=new AuditReadBoundary({t:copy[locale],children:null});
    boundary.state={unavailable:true};
    const html=renderToStaticMarkup(boundary.render());
    expect(html).toContain(copy[locale].readUnavailable);
    expect(html).not.toContain('<button');
  });
  it.each([401,403])('maps current access failure %s without held rows',status=>{
    current.locale='en';current.result={isPending:false,isError:true,error:new ApiError(status,'denied',''),data:{results:[{source:'trust',state:'ready',page:fixture.success}]},refetch:vi.fn()};
    const html=renderToStaticMarkup(<SourcePanel source="trust" initial={fixture.query} scope="current"/>);
    expect(html).toContain(status===401?copy.en.signIn:copy.en.denied);expect(html).not.toContain(fixture.success.items[0].operation_id);
  });
  it('drops retained private rows on failure',()=>{
    current.result={isPending:false,isError:true,isFetching:false,data:{results:[{source:'trust',state:'ready',page:fixture.success}]},refetch:vi.fn()};
    expect(renderToStaticMarkup(<SourcePanel source="trust" initial={fixture.query} scope="current"/>)).not.toContain(fixture.success.items[0].operation_id);
  });
});
