import { describe, expect, it } from 'vitest';
import type { WatchSummary } from '@contracts/contracts-catalog/discovery';
import { browseSections } from './browse-sections';

function watch(id: string, brand: string, mode: WatchSummary['sale_mode'], photo: string = id): WatchSummary {
  return {id, revision: 1, title: id, brand, model: 'Model', location: 'Beirut', price: null, sale_mode: mode, sale_state: 'available',
    thumbnail: {id: photo, url: `/photos/${photo}`, alt: id}, published_at: '2026-01-01T00:00:00Z', ends_at: null, demo: false};
}
const ids = (watches: WatchSummary[]) => watches.map(item => item.id);

describe('browsing sections', () => {
  it('keeps featured watches out of the newest row and never repeats a photo across the two', () => {
    const all = [watch('a', 'Omega', 'auction'), watch('b', 'Omega', 'fixed'), watch('c', 'Seiko', 'fixed', 'b'), watch('d', 'Seiko', 'offer')];
    const sections = browseSections([all[0]], all);
    expect(ids(sections.lead)).toEqual(['a']);
    expect(ids(sections.newest)).toEqual(['b', 'd']);
  });
  it('orders brands by how many watches they hold and prefers a photo not yet shown', () => {
    const all = Array.from({length: 10}, (_, index) => watch(`w${index}`, index < 9 ? 'Seiko' : 'Omega', 'fixed'));
    const sections = browseSections([], all);
    expect(sections.brands.map(brand => [brand.value, brand.count])).toEqual([['Seiko', 9], ['Omega', 1]]);
    expect(ids(sections.newest)).toEqual(['w0', 'w1', 'w2', 'w3']);
    expect(sections.brands[0].cover.id).toBe('w4');
    expect(sections.categories.map(category => category.value)).toEqual(['fixed']);
  });
  it('shows two rows of newest watches when the tiles still have photos of their own', () => {
    const all = Array.from({length: 12}, (_, index) => watch(`w${index}`, 'Seiko', 'fixed'));
    const sections = browseSections([], all);
    expect(sections.newest).toHaveLength(8);
    expect([sections.brands[0].cover.id, sections.categories[0].cover.id]).toEqual(['w8', 'w9']);
  });
  it('gives a tile with one unshown photo that photo before a tile with more takes it', () => {
    const all = [watch('a', 'Omega', 'fixed'), watch('b', 'Omega', 'fixed'), watch('c', 'Omega', 'fixed'), watch('d', 'Omega', 'fixed'),
      watch('e', 'Seiko', 'auction'), watch('f', 'Seiko', 'fixed')];
    const sections = browseSections([], all);
    expect(ids(sections.newest)).toEqual(['a', 'b', 'c', 'd']);
    expect(sections.categories.map(category => [category.value, category.cover.id])).toEqual([['auction', 'e'], ['fixed', 'f']]);
  });
  it('shows no section for an empty collection', () => {
    expect(browseSections([], [])).toEqual({lead: [], newest: [], brands: [], categories: []});
  });
});
