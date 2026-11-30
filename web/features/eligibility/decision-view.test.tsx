import {expect, it, vi} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {DecisionView, eligibilityDecision} from './decision-view';

const fixture=vi.hoisted(()=>({locale:'en' as 'en'|'ar'}));
vi.mock('@/shell/locale-context',()=>({useLocale:()=>fixture.locale}));
vi.mock('../identity/session',()=>({authenticatedRequest:vi.fn()}));

it.each(['en','ar'] as const)('keeps decision fields and native POST activation in %s',locale=>{
  fixture.locale=locale;
  const html=renderToStaticMarkup(<DecisionView fingerprint="current-scope"/>);
  expect(html).toMatch(/<form[^>]*method="post"/);
  for(const name of ['consent','revision','reason'])expect(html).toContain(`name="${name}"`);
  expect(html).toMatch(/<button[^>]*type="submit"/);
  expect(html).not.toContain('current-scope');
});

it('captures current FormData and local digits without changing the review command',()=>{
  const data=new FormData();data.set('consent','current-reference');data.set('revision','١۲');data.set('reason','Earlier wording');
  data.set('reason','Current private reason');
  expect(eligibilityDecision(data,'correction','operation-reference')).toEqual({schema_version:'eligibility-command.v1',operation_id:'operation-reference',consent_id:'current-reference',expected_revision:12,kind:'review',verdict:'correction',reason:'Current private reason'});
});
