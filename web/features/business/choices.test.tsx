import { beforeEach, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { useBusinessChoices } from './choices';

const state = vi.hoisted(() => ({ mine: {} as Record<string, unknown> }));
vi.mock('./mine', () => ({ useMyBusinesses: () => state.mine }));
vi.mock('@/shell/locale-context', () => ({ useLocale: () => 'en' }));

const ids = ['00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000002'];
function choices() {
  let answer!: ReturnType<typeof useBusinessChoices>;
  function Probe() { answer = useBusinessChoices(ids); return null; }
  renderToStaticMarkup(<Probe />);
  return answer;
}
const answered = (...names: string[]) => ({ data: { items: names.map((name, index) => ({ id: ids[index], name })) }, isPending: false, isError: false });
beforeEach(() => { state.mine = answered('Sample Cedar Watches', 'Sample Harbour Atelier'); });

it('names every held business', () => {
  expect(choices().choices).toEqual([
    { value: ids[0], label: 'Sample Cedar Watches', disabled: false },
    { value: ids[1], label: 'Sample Harbour Atelier', disabled: false },
  ]);
});

it.each([
  ['are still loading', { data: undefined, isPending: true, isError: false }, false],
  ['failed to load', { data: undefined, isPending: false, isError: true }, true],
])('never offers or prints a reference while names %s', (_, mine, failed) => {
  state.mine = mine;
  const answer = choices();
  expect(answer.failed).toBe(failed);
  expect(answer.choices.map(choice => choice.disabled)).toEqual([true, true]);
  expect(new Set(answer.choices.map(choice => choice.label)).size).toBe(2);
  for (const choice of answer.choices) expect(choice.label).not.toContain('00000000');
});

it('holds back only the business the answer leaves out', () => {
  state.mine = answered('Sample Cedar Watches');
  expect(choices().choices.map(({ label, disabled }) => [label, disabled])).toEqual([
    ['Sample Cedar Watches', false], ['Business name unavailable', true],
  ]);
});

it('numbers businesses that share a name', () => {
  state.mine = answered('Sample Cedar Watches', 'Sample Cedar Watches');
  expect(choices().choices.map(choice => choice.label)).toEqual(['Sample Cedar Watches (1)', 'Sample Cedar Watches (2)']);
});
