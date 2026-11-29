import type { WatchSummary } from '@contracts/contracts-catalog/discovery';

const modes = ['auction','fixed','offer'] as const;
const photoOf = (watch: WatchSummary) => watch.thumbnail?.url ?? watch.id;

/** Splits the loaded watches into the browsing sections. A photo is not shown twice while
 * another is left to show: the two watch rows skip a repeated one, and each tile prefers a new one. */
export function browseSections(featured: WatchSummary[], collection: WatchSummary[]) {
  const shown = new Set<string>();
  const take = (watches: WatchSummary[], limit: number) => {
    const picked: WatchSummary[] = [];
    for (const watch of watches) {
      if (picked.length === limit) break;
      if (shown.has(photoOf(watch))) continue;
      shown.add(photoOf(watch));
      picked.push(watch);
    }
    return picked;
  };
  const lead = take(featured, 3);
  const leading = new Set(lead.map(watch => watch.id));
  const tiles = Math.min(new Set(collection.map(watch => watch.brand)).size, 12) + modes.filter(mode => collection.some(watch => watch.sale_mode === mode)).length;
  // A second row of newest watches only when enough are left over to give every tile its own photo.
  const newest = take(collection.filter(watch => !leading.has(watch.id)), collection.length - lead.length - tiles >= 8 ? 8 : 4);
  const cover = (watches: WatchSummary[]) => {
    const watch = watches.find(item => !shown.has(photoOf(item))) ?? watches[0];
    shown.add(photoOf(watch));
    return watch;
  };
  const byBrand = new Map<string, WatchSummary[]>();
  for (const watch of collection) byBrand.set(watch.brand, [...(byBrand.get(watch.brand) ?? []), watch]);
  const brands = [...byBrand]
    .sort(([a, first], [b, second]) => second.length - first.length || a.localeCompare(b, 'en'))
    .slice(0, 12)
    .map(([value, watches]) => ({value, count: watches.length, cover: cover(watches)}));
  const categories = modes.flatMap(value => {
    const watches = collection.filter(watch => watch.sale_mode === value);
    return watches.length ? [{value, count: watches.length, cover: cover(watches)}] : [];
  });
  return {lead, newest, brands, categories};
}
