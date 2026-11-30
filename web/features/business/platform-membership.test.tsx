import type { ReactElement, ReactNode } from 'react';
import { beforeEach, expect, it, vi } from 'vitest';
import type { Membership } from '@contracts/contracts-identity/businesses';
import type { Page } from '@contracts/contracts-identity/businesses/workspace_v2';
const state = vi.hoisted(() => ({
  slots: [] as unknown[], index: 0, scope: 'test-access',
  query: { data: undefined as Page<Membership> | undefined, isError: false, isPending: false, isFetching: false, error: null as Error | null, refetch: vi.fn() },
  list: { data: { items: [{ id: 'test-business', public_name: 'Test Watch House' }], total: 1, page: 1, page_size: 25 }, isError: false, isPending: false, error: null },
  request: vi.fn(),
}));
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(), useEffect: () => {},
  useState: (initial: unknown) => {
    const index = state.index++;
    if (!(index in state.slots)) state.slots[index] = initial;
    return [state.slots[index], (next: unknown) => {
      state.slots[index] = typeof next === 'function' ? next(state.slots[index]) : next;
    }];
  },
}));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => 'en' }));
vi.mock('./reads', () => ({ directoryRead: vi.fn(),
  useBusinessRead: ({ queryKey }: { queryKey: readonly unknown[] }) => queryKey[1] === 'businesses' ? state.list : state.query }));
vi.mock('./transport', () => ({ businessRequest: state.request }));
vi.mock('@/shell/access-context', () => ({ useAccessContext: () => ({ fingerprint: state.scope }) }));
vi.mock('@/features/identity/session', () => ({ useSession: () => ({ principal: { permissions: ['identity.membership.manage'] } }) }));
import { CommandForm } from './command-form';
import { PlatformMemberships } from './platform-membership';
import { BusinessOperation } from './operation-v2';
import en from './en.json';

function elements(node: ReactNode): ReactElement<Record<string, unknown>>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as ReactElement<Record<string, unknown>>;
  return [element, ...elements(element.props.children as ReactNode)];
}
const member: Membership = { id: 'test-member', business_id: 'test-business', subject_id: 'test-colleague', revision: 3,
  state: 'active', capabilities: ['business.records.read'], qualifications: [], intervention_scope: 'Current scope' };
const answer = (revision: number): Page<Membership> => ({ items: [{ ...member, revision }], total: 1, page: 1, page_size: 25 });
const render = () => { state.index = 0; return elements(PlatformMemberships()); };
const editor = (nodes: ReturnType<typeof render>) => nodes.find(node => node.type === CommandForm)!;
beforeEach(() => {
  state.slots = []; state.scope = 'test-access'; state.query.data = answer(3); state.query.isError = false; state.query.error = null;
  state.request.mockReset();
});
it.each(['failed', 'newer'])('retains the unresolved editor and exact recovery request through a %s refresh', async refresh => {
  const initial = render(), form = editor(initial);
  const card = initial.find(node => node.key === 'test-member:3')!;
  const pending = form.props.onPending as (value: boolean, id: string) => void;
  const operation = new BusinessOperation();
  const data = new FormData();
  data.set('state', 'active'); data.set('scope', 'Current scope'); data.set('reason', 'Current staff update');
  data.append('capabilities', 'business.records.read');
  state.request.mockRejectedValueOnce(new TypeError('Response unavailable'));
  pending(true, operation.id);
  const submit = form.props.submit as Parameters<typeof CommandForm>[0]['submit'];
  await expect(submit(data, operation)).rejects.toThrow('Response unavailable');
  const original = state.request.mock.calls[0];
  state.query.data = refresh === 'failed' ? undefined : answer(4);
  state.query.isError = refresh === 'failed';
  const retained = render();
  expect(retained.find(node => node.key === card.key)?.type).toBe(card.type);
  expect(retained.some(node => node.key === 'test-member:4')).toBe(false);
  expect(editor(retained).type).toBe(form.type);
  expect(editor(retained).props.disabled).toBe(true);
  state.request.mockResolvedValue({ revision: 4, state: 'active' });
  await expect(operation.recover()).resolves.toMatchObject({ operation_id: operation.id, operation_state: 'committed' });
  expect(state.request.mock.calls[1]).toEqual(original);
  pending(false, operation.id);
  const resolved = render();
  expect(resolved.some(node => node.key === card.key)).toBe(false);
  if (refresh === 'newer') expect(resolved.some(node => node.key === 'test-member:4')).toBe(true);
});
it('clears retained private editors when access changes', () => {
  const form = editor(render());
  (form.props.onPending as (value: boolean, id: string) => void)(true, 'test-operation');
  render();
  state.scope = 'test-revoked-access'; state.query.data = undefined; state.query.isError = true;
  expect(render().some(node => node.key === 'test-member:3')).toBe(false);
});


it.each([401, 403])('clears denied private records during an unresolved command %i', async status => {
  const { ApiError } = await import('@/lib/api/client');
  const form = editor(render());
  (form.props.onPending as (value: boolean, id: string) => void)(true, 'test-operation');
  state.query.isError = true; state.query.error = new ApiError(status, 'denied', '');
  expect(render().some(node => node.key === 'test-member:3')).toBe(false);
  state.query.data = undefined; state.query.error = new TypeError('Unavailable');
  expect(render().some(node => node.key === 'test-member:3')).toBe(false);
});

it('picks the business once from the official list, and grants on that business', async () => {
  const first = render();
  expect(first.some(node => node.type === 'h2' && node.props.children === en.platformMembership)).toBe(true);
  expect(first.find(node => node.props.name === 'business')?.props.options).toEqual([{ value: 'test-business', label: 'Test Watch House' }]);
  // Until a business is open, only the member editors show; the grant form needs the chosen business.
  expect(first.filter(node => node.type === CommandForm)).toHaveLength(1);
  state.slots[0] = 'test-business';
  const grant = render().filter(node => node.type === CommandForm).at(-1)!;
  const fields = elements(grant.props.children as ReactNode);
  expect(fields.some(node => node.props.name === 'business')).toBe(false);
  expect(fields.find(node => node.props.name === 'scope')?.props.label).toBe(en.scopeNote);
  const data = new FormData();
  data.set('subject', 'test-colleague'); data.set('scope', 'Front desk only'); data.set('reason', 'New colleague access');
  data.append('capabilities', 'business.records.read');
  state.request.mockResolvedValue({ revision: 1, state: 'active' });
  await (grant.props.submit as Parameters<typeof CommandForm>[0]['submit'])(data, new BusinessOperation());
  expect(JSON.parse(state.request.mock.calls[0][1].body)).toMatchObject({ business_id: 'test-business', subject_id: 'test-colleague' });
});

it('never carries a grant draft or receipt into another business', () => {
  const grant = () => render().find(node => String(node.key).startsWith('grant:'))!;
  render();
  state.slots[0] = 'test-business';
  const first = grant();
  state.slots[0] = 'second-business';
  const second = grant();
  // A new key remounts the card, so its form starts empty.
  expect(second.key).not.toBe(first.key);
  expect(elements(second).some(node => node.type === CommandForm)).toBe(true);
});
