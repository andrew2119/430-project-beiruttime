import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { Select, Textarea } from '@beirut-time/ui/foundation';
const mounted = vi.hoisted(() => ({ slots: [] as unknown[], cursor: 0, locale: 'en' }));
vi.mock('react', async () => ({
  ...await vi.importActual('react'),
  useState: (initial: unknown) => {
    const slot = mounted.cursor++;
    if (!(slot in mounted.slots)) mounted.slots[slot] = initial;
    return [mounted.slots[slot], (next: unknown) => {
      mounted.slots[slot] = typeof next === 'function' ? next(mounted.slots[slot]) : next;
    }];
  },
}));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => mounted.locale }));
vi.mock('@/features/identity/session', () => ({ authenticatedRequest: async () => null }));
import type { ReviewCommand } from './api';
import { ReviewForm } from './form';
type Node = ReactElement<Record<string, unknown>>;
function elements(value: ReactNode): Node[] {
  if (!isValidElement(value)) return [];
  const node = value as Node;
  return [node, ...Children.toArray(node.props.children as ReactNode).flatMap(elements)];
}
const purchase = { purchase_id: 'purchase-1', watch_id: 'watch-1', organization_id: null, seller_id: 'seller-1', released_at: '2026-11-20T10:00:00Z', source_revision: 2, quote_revision: 3, policy_revision: 4 };
it('keeps the form and sends the same command again through both locale transitions', async () => {
  mounted.slots = []; mounted.locale = 'en';
  let finish!: (value: 'pending') => void;
  const transport = vi.fn((_command: ReviewCommand) => { void _command; return new Promise<'pending'>(resolve => { finish = resolve; }); });
  const draw = () => { mounted.cursor = 0; return ReviewForm({ purchase, actor: 'buyer-1', transport, onSend: () => {}, onReload: () => {} }); };
  const field = (id: string) => elements(draw()).find(node => node.props.id === id)!;
  const change = (id: string, value: string) => (field(id).props.onValueChange as (value: string) => void)(value);
  change('review-rating-purchase-1', '1');
  change('review-text-purchase-1', 'نقد طويل mixed 🕰️');
  expect(field('review-rating-purchase-1').type).toBe(Select);
  expect(field('review-text-purchase-1').type).toBe(Textarea);
  const send = () => (elements(draw()).find(node => node.type === 'form')!.props.onSubmit as (event: unknown) => void)({ preventDefault() {} });
  send();
  const [command] = transport.mock.calls[0];
  expect(command).toMatchObject({ kind: 'create', subject_id: 'purchase-1', watch_id: 'watch-1', actor_id: 'buyer-1', expected_revision: 0, source_revision: 2, quote_revision: 3, policy_revision: 4, rating: 1, text: 'نقد طويل mixed 🕰️' });
  for (const locale of ['ar', 'en']) {
    mounted.locale = locale;
    expect(field('review-rating-purchase-1').props.value).toBe('1');
    expect(field('review-text-purchase-1').props.value).toBe('نقد طويل mixed 🕰️');
    expect(field('review-text-purchase-1').props.disabled).toBe(true);
    send();
    expect(transport).toHaveBeenCalledTimes(1);
  }
  finish('pending');
  await Promise.resolve(); await Promise.resolve();
  send();
  expect(transport.mock.calls[1][0]).toEqual(command);
});
