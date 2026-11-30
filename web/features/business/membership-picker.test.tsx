import { PageReadProvider } from '@/lib/page-speed/provider';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ locale: 'en', permissions: [] as string[], mine: {} as { data?: unknown; isLoading: boolean; error: unknown } }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => state.locale }));
vi.mock('@/shell/access-context', () => ({ useAccessContext: () => ({ fingerprint: 'current' }) }));
vi.mock('@/features/identity/session', () => ({ useSession: () => ({ principal: { actor: { subject_id: 'owner' }, roles: ['dealer'], permissions: state.permissions }, access_token: 'memory' }) }));
vi.mock('next/navigation', () => ({ usePathname: () => '/business/membership', useRouter: () => ({ push: vi.fn() }) }));
vi.mock('./mine', () => ({ useMyBusinesses: () => state.mine }));
import en from './en.json';
import ar from './ar.json';
import Memberships from './membership';

const owned = { id: '00000000-0000-4000-8000-000000000001', name: 'Sample Cedar Watches', kind: 'dealer', role: 'owner', capabilities: [] };
const worked = { id: '00000000-0000-4000-8000-000000000002', name: 'Sample Harbor Time', kind: 'brand', role: 'colleague', capabilities: [] };
// Copy as it appears in rendered markup, where an apostrophe is escaped.
const shown = (value: string) => renderToStaticMarkup(<>{value}</>);
function render(items: unknown[] | undefined, isLoading = false, permissions: string[] = []) {
  state.permissions = permissions;
  state.mine = { data: items && { items, total: items.length }, isLoading, error: null };
  return renderToStaticMarkup(<PageReadProvider><Memberships /></PageReadProvider>);
}

describe.each(['en', 'ar'])('colleague management business picker in %s', locale => {
  it('offers only the businesses the person owns, by name', () => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    const html = render([owned, worked]);
    expect(html).toContain(copy.ownedBusiness); expect(html).toContain(copy.openStaff);
    expect(html).toMatch(new RegExp(`<option value="${owned.id}"[^>]*>Sample Cedar Watches</option>`));
    expect(html).not.toContain(worked.name); expect(html).not.toContain(worked.id);
    expect(html).not.toContain(copy.businessId);
  });
  it('explains that only an owner manages colleagues when the person owns no business', () => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    const html = render([worked]);
    expect(html).toContain(copy.noOwnedBusiness); expect(html).toContain(copy.noOwnedBusinessHelp);
    expect(html).not.toContain('name="business"');
  });
  it('gives the platform team its own tool without the owner advice when it owns no business', () => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    const html = render([], false, ['identity.membership.manage']);
    expect(html).toContain(copy.platformMembership);
    expect(html).not.toContain(copy.noOwnedBusiness); expect(html).not.toContain(shown(copy.noOwnedBusinessHelp));
    expect(html).not.toContain(copy.ownedBusiness);
  });
  it('shows no picker while the businesses are still loading', () => {
    state.locale = locale; const copy = locale === 'ar' ? ar : en;
    const html = render(undefined, true);
    expect(html).not.toContain('name="business"'); expect(html).not.toContain(copy.noOwnedBusiness);
  });
});
