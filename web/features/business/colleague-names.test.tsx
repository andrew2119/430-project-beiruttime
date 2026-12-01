import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { StaffWorkspace } from '@contracts/contracts-identity/businesses/workspace_v2';
import { ApiError } from '@/lib/api/client';
const state = vi.hoisted(() => ({ locale: 'en', request: vi.fn() }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => state.locale }));
vi.mock('@/features/identity/session', () => ({ useSession: () => ({ principal: { actor: { subject_id: 'owner' } }, access_token: 'memory' }) }));
vi.mock('@/shell/access-context', () => ({ useAccessContext: () => ({ fingerprint: 'current' }) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/business/membership', useRouter: () => ({ push: vi.fn() }) }));
vi.mock('./transport', () => ({ businessRequest: state.request, command: vi.fn(), businessFile: vi.fn() }));
import en from './en.json';
import ar from './ar.json';
import { StaffEditor } from './membership';
import { ColleagueFinder, NoPersonFound, PersonConfirmation, findPerson, type FoundPerson } from './colleague-finder';
import { Feedback } from './components';

const colleague = '00000000-0000-4000-8000-000000000011';
const stranger = '00000000-0000-4000-8000-000000000012';
const workspace: StaffWorkspace = {
  organization_id: '00000000-0000-4000-8000-000000000001', actor_id: 'owner', can_manage: true,
  ceiling_revision: 2, ceiling: ['business.records.read'], responsibilities_current: true, jobs: [],
  replacements: [{ subject_id: colleague, display_name: 'Sample Colleague Karim', revision: 1 }],
  items: [{ subject_id: colleague, display_name: 'Sample Colleague Karim', email: 'karim@example.test', revision: 1,
    state: 'active', permissions: ['business.records.read'], ordinary: true }],
  total: 1, page: 1, page_size: 25,
};
// Copy as it appears in rendered markup, where an apostrophe is escaped.
const shown = (value: string) => renderToStaticMarkup(<>{value}</>);
const found = { id: stranger, display_name: 'Sample Stranger Lina', email: 'lina@example.test', membership: null };
type Membership = NonNullable<FoundPerson['membership']>;
// A found person as the lookup returns them, with their membership of this business.
const member = (id: string, membership: Membership) => ({ ...found, id, membership });

describe.each(['en', 'ar'])('colleagues by name in %s', locale => {
  it('names each colleague with their email instead of an account reference', () => {
    state.locale = locale;
    const html = renderToStaticMarkup(<StaffEditor data={workspace} member={workspace.items[0]} refresh={vi.fn()} />);
    expect(html).toMatch(/<h2><bdi>Sample Colleague Karim<\/bdi><\/h2>/);
    expect(html).toContain('<span class="bt-middle-truncate" dir="ltr" title="karim@example.test" data-verbatim=""><span class="bt-middle-truncate-head">karim</span><span class="bt-middle-truncate-tail">@example.test</span></span>');
    expect(html).not.toContain(`>${colleague}<`);
  });
  it('labels each responsible replacement by name', () => {
    state.locale = locale;
    const html = renderToStaticMarkup(<StaffEditor data={workspace} person={found} refresh={vi.fn()} />);
    expect(html).toMatch(new RegExp(`<option value="${colleague}"[^>]*>Sample Colleague Karim</option>`));
  });
  it('asks for a whole email address instead of an account reference to add a colleague', () => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    const html = renderToStaticMarkup(<ColleagueFinder data={workspace} onConfirm={vi.fn()} />);
    expect(html).toContain(copy.addColleague); expect(html).toContain(copy.addColleagueHelp);
    expect(html).toContain(shown(copy.colleagueEmail)); expect(html).toContain(copy.findColleague);
    expect(html).toContain('type="email"'); expect(html).toContain('name="email"');
    expect(html).not.toContain('name="subject"'); expect(html).not.toContain(copy.subjectId);
  });
  it('shows the found name and email for the owner to confirm before giving access', () => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    const html = renderToStaticMarkup(<PersonConfirmation people={[found]} data={workspace} onConfirm={vi.fn()} onSearchAgain={vi.fn()} />);
    expect(html).toContain(copy.confirmColleague); expect(html).toContain(copy.confirmColleagueAction);
    expect(html).toContain('<bdi>Sample Stranger Lina</bdi>'); expect(html).toContain('<span class="bt-middle-truncate" dir="ltr" title="lina@example.test" data-verbatim=""><span class="bt-middle-truncate-head">lina</span><span class="bt-middle-truncate-tail">@example.test</span></span>');
    expect(html).toContain(copy.searchAgain); expect(html).not.toContain(stranger);
  });
  it('gives the confirmed person their first access by their reference without asking for it', () => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    const html = renderToStaticMarkup(<StaffEditor data={workspace} person={found} refresh={vi.fn()} onCancel={vi.fn()} />);
    expect(html).toContain('<bdi>Sample Stranger Lina</bdi>'); expect(html).toContain(copy.grantAction);
    expect(html).toContain(copy.searchAgain); expect(html).not.toContain('name="subject"');
  });
  it('says a person found by email already works for the business', () => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    const html = renderToStaticMarkup(<PersonConfirmation people={[member(colleague, { state: 'active', ordinary: true })]} data={workspace}
      onConfirm={vi.fn()} onSearchAgain={vi.fn()} />);
    expect(html).toContain(copy.alreadyColleague); expect(html).not.toContain(copy.confirmColleagueAction);
  });
  it('tells the owner a found address is their own and only the platform team changes it', () => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    const self = { ...workspace.items[0], subject_id: 'owner', ordinary: false };
    const html = renderToStaticMarkup(<PersonConfirmation people={[member('owner', { state: 'active', ordinary: false })]} data={{ ...workspace, items: [self, ...workspace.items] }}
      onConfirm={vi.fn()} onSearchAgain={vi.fn()} />);
    expect(html).toContain(shown(copy.colleagueIsYou)); expect(html).not.toContain(shown(copy.alreadyColleague));
    expect(html).not.toContain(shown(copy.colleagueIsOwner)); expect(html).not.toContain(copy.confirmColleagueAction);
  });
  it('says a found co-owner is an owner whose access only the platform team changes', () => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    const coOwner = { ...workspace.items[0], subject_id: stranger, ordinary: false };
    const html = renderToStaticMarkup(<PersonConfirmation people={[member(stranger, { state: 'active', ordinary: false })]}
      data={{ ...workspace, items: [...workspace.items, coOwner] }} onConfirm={vi.fn()} onSearchAgain={vi.fn()} />);
    expect(html).toContain(shown(copy.colleagueIsOwner)); expect(html).not.toContain(shown(copy.alreadyColleague));
    expect(html).not.toContain(copy.confirmColleagueAction);
  });
  it.each(['revoked', 'suspended'] as const)('says a %s owner is not a current owner and only the platform team changes their access', ownerState => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    const owner = { ...workspace.items[0], subject_id: stranger, ordinary: false, state: ownerState };
    const html = renderToStaticMarkup(<PersonConfirmation people={[member(stranger, { state: ownerState, ordinary: false })]}
      data={{ ...workspace, items: [...workspace.items, owner] }} onConfirm={vi.fn()} onSearchAgain={vi.fn()} />);
    expect(html).not.toContain(shown(copy.colleagueIsOwner)); expect(html).not.toContain(copy.confirmColleagueAction);
    expect(html).toContain(shown(ownerState === 'revoked' ? copy.ownerRemoved : copy.ownerSuspended));
  });
  it.each(['revoked', 'suspended'] as const)('says a %s colleague is not current and how to give access back', memberState => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    const items = [{ ...workspace.items[0], state: memberState }];
    const html = renderToStaticMarkup(<PersonConfirmation people={[member(colleague, { state: memberState, ordinary: true })]} data={{ ...workspace, items }}
      onConfirm={vi.fn()} onSearchAgain={vi.fn()} />);
    const answer = memberState === 'revoked' ? copy.colleagueRemoved : copy.colleagueSuspended;
    expect(html).not.toContain(shown(copy.alreadyColleague)); expect(html).not.toContain(copy.confirmColleagueAction);
    expect(html).toContain(shown(answer)); expect(answer).toContain(copy.grantAction);
    // Their section may be on another page of the list, so the answer points to the list, not the page on screen.
    expect(answer).toContain(locale === 'ar' ? 'ضمن هذه القائمة' : 'in their section of this list');
  });
  it.each([
    ['a co-owner', { state: 'active', ordinary: false }, 'colleagueIsOwner'],
    ['a removed colleague', { state: 'revoked', ordinary: true }, 'colleagueRemoved'],
    ['an active colleague', { state: 'active', ordinary: true }, 'alreadyColleague'],
  ] as const)('answers for %s listed on another page of the list, not the page on screen', (_, membership, answer) => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    // Page 1 of 26 memberships is on screen, and the found person is not on it.
    const html = renderToStaticMarkup(<PersonConfirmation people={[member(stranger, membership)]} data={{ ...workspace, total: 26 }}
      onConfirm={vi.fn()} onSearchAgain={vi.fn()} />);
    expect(html).not.toContain(copy.confirmColleagueAction); expect(html).toContain(shown(copy[answer]));
  });
  it('lets the owner choose between people who verified the same address', () => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    const other = { id: '00000000-0000-4000-8000-000000000013', display_name: 'Sample Stranger Nour', email: found.email, membership: null };
    const html = renderToStaticMarkup(<PersonConfirmation people={[found, other]} data={workspace} onConfirm={vi.fn()} onSearchAgain={vi.fn()} />);
    expect(html).toContain(copy.chooseColleague); expect(html).not.toContain(copy.confirmColleague);
    expect(html).toContain('<bdi>Sample Stranger Lina</bdi>'); expect(html).toContain('<bdi>Sample Stranger Nour</bdi>');
    expect(html.split(copy.confirmColleagueAction)).toHaveLength(3);
  });
  it('explains a missed address and too many searches in plain words', () => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    expect(renderToStaticMarkup(<NoPersonFound />)).toContain(copy.noAccountFound);
    expect(renderToStaticMarkup(<Feedback error={new ApiError(429, 'try_later', 'sample')} />)).toContain(copy.tooManySearches);
  });
});

it('looks people up by the whole address the owner entered for that business only', async () => {
  state.request.mockResolvedValue({ items: [{ id: stranger, display_name: 'Sample Stranger Lina', membership: null }] });
  expect(await findPerson(workspace.organization_id, 'lina@example.test')).toEqual({ items: [{ id: stranger, display_name: 'Sample Stranger Lina', membership: null }] });
  expect(state.request).toHaveBeenCalledWith(`/v2/business-staff/workspaces/${workspace.organization_id}/people`,
    { method: 'POST', body: JSON.stringify({ email: 'lina@example.test' }) });
});
