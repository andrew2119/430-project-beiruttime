import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import FitMeasurement from './view';
import { copy, pageCopy } from './copy';
import { copy as start } from '@/features/care-start/copy';

const world=vi.hoisted(()=>({locale:'en' as 'en'|'ar',own:undefined as unknown,failed:false,asked:[] as unknown[]}));
vi.mock('next/navigation',()=>({useSearchParams:()=>new URLSearchParams()}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>world.locale}));
vi.mock('@/shell/access-context',()=>({useAccessContext:()=>({fingerprint:'current',roles:['buyer']})}));
vi.mock('@/features/identity/session',()=>({useSession:()=>null,useSessionState:()=>'authenticated',signInHref:()=>'',refreshSession:vi.fn(),authenticatedRequest:vi.fn()}));
vi.mock('@/lib/page-speed/read',()=>({usePageRead:(read:{queryKey?:readonly unknown[]}|null)=>{
  const key=JSON.stringify(read);world.asked.push(key);
  const mine=key.includes('care-cases.v1');
  return {data:mine?world.own:undefined,error:mine&&world.failed?new Error('down'):null,isError:mine&&world.failed,isFetching:!mine,refetch:vi.fn()};
}}));
vi.mock('@/lib/page-speed/arrival',()=>({AnswerArrival:({children}:{children:React.ReactNode})=>children}));
vi.mock('./api',()=>({contextRead:(scope:unknown)=>({scope}),saveMeasurement:vi.fn()}));
vi.mock('@/features/care-start/case',()=>({careCaseRead:()=>({key:'care-cases.v1'})}));

const mine={request_id:'00000000-0000-4000-8000-000000000001',watch_id:'00000000-0000-4000-8000-000000000002',
  organization_id:'00000000-0000-4000-8000-000000000003',customer_id:'00000000-0000-4000-8000-000000000004',business_name:'Example business',
  capabilities:['bracelet_fit']};
beforeEach(()=>{world.locale='en';world.own=undefined;world.failed=false;world.asked=[];});

it('opens the measurement for the saved business without a typed reference',()=>{
  world.own={case:mine};
  renderToStaticMarkup(<FitMeasurement/>);
  expect(world.asked.some(key=>String(key).includes(mine.watch_id)&&String(key).includes(mine.customer_id))).toBe(true);
});
it.each(['en','ar'] as const)('asks for a business when none is saved in %s',locale=>{
  world.locale=locale;world.own={case:null};
  const html=renderToStaticMarkup(<FitMeasurement/>);
  expect(html).toContain(start[locale].fit.startBody);
  expect(html).toContain(`href="/${locale}/services?purpose=servicing"`);
  expect(html).not.toContain('<input');
});
it.each(['en','ar'] as const)('says when the saved business does not offer fit in %s',locale=>{
  world.locale=locale;world.own={case:{...mine,capabilities:['cleaning']}};
  const html=renderToStaticMarkup(<FitMeasurement/>);
  expect(html).toContain(start[locale].notOffered.fit.title);
  expect(html).toContain(`href="/${locale}/services?purpose=servicing"`);
  expect(html).not.toContain('<input');
});
it.each(['en','ar'] as const)('asks for extra links in its own words in %s',locale=>{
  world.locale=locale;world.own={case:null};
  const html=renderToStaticMarkup(<FitMeasurement addLinks/>);
  expect(html).toContain(pageCopy(locale,true).title);
  expect(html).toContain(start[locale].enlargement.startBody);
  expect(html).not.toContain('<input');
});
it('offers a retry when the saved business cannot be read',()=>{
  world.failed=true;
  const html=renderToStaticMarkup(<FitMeasurement/>);
  expect(html).toContain(copy.en.unavailable);expect(html).toContain(copy.en.reload);
});
