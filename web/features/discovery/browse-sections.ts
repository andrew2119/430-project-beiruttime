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
  const byBrand = new Map<string, WatchSummary[]>();
  for (const watch of collection) byBrand.set(watch.brand, [...(byBrand.get(watch.brand) ?? []), watch]);
  const brandGroups = [...byBrand]
    .sort(([a, first], [b, second]) => second.length - first.length || a.localeCompare(b, 'en'))
    .slice(0, 12)
    .map(([value, watches]) => ({value, watches}));
  const modeGroups = modes.map(value => ({value, watches: collection.filter(watch => watch.sale_mode === value)})).filter(group => group.watches.length);
  const unshown = (watches: WatchSummary[]) => watches.filter(item => !shown.has(photoOf(item)));
  // The tile with the fewest photos still unshown chooses first, so another tile does not take its only one.
  const covers = new Map<WatchSummary[], WatchSummary>();
  const waiting = [...brandGroups, ...modeGroups].map(group => group.watches);
  while (waiting.length) {
    waiting.sort((a, b) => unshown(a).length - unshown(b).length);
    const watches = waiting.shift()!;
    const watch = unshown(watches)[0] ?? watches[0];
    shown.add(photoOf(watch));
    covers.set(watches, watch);
  }
  const brands = brandGroups.map(({value, watches}) => ({value, count: watches.length, cover: covers.get(watches)!}));
  const categories = modeGroups.map(({value, watches}) => ({value, count: watches.length, cover: covers.get(watches)!}));
  return {lead, newest, brands, categories};
}
