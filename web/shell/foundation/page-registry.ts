import internalPages from '@/lib/page-speed/pages.json';
import publicPages from './pages.json';
import auctionExceptions from '@/features/auction-exceptions/delivery-contract.json';
import auditReferences from '@/features/audit-references/delivery-contract.json';
import authorizedWork from '@/features/authorized-work/delivery-contract.json';
import business from '@/features/business/delivery-contract.json';
import cancellations from '@/features/cancellations/delivery-contract.json';
import cleaning from '@/features/cleaning/delivery-contract.json';
import consent from '@/features/consent/delivery-contract.json';
import fitMeasurement from '@/features/fit-measurement/delivery-contract.json';
import help from '@/features/help-policies/delivery-contract.json';
import identity from '@/features/identity/delivery-contract.json';
import inbox from '@/features/inbox/delivery-contract.json';
import jobChanges from '@/features/job-changes/delivery-contract.json';
import listingLifecycle from '@/features/listing-lifecycle/delivery-contract.json';
import questions from '@/features/listing-questions/delivery-contract.json';
import maintenance from '@/features/maintenance/delivery-contract.json';
import passports from '@/features/passports/delivery-contract.json';
import payoutRecipients from '@/features/payout-recipients/delivery-contract.json';
import inspections from '@/features/private-inspection/delivery-contract.json';
import bids from '@/features/proxy-bid/delivery-contract.json';
import reduction from '@/features/reduction/delivery-contract.json';
import saleWorkspace from '@/features/sale-workspace/delivery-contract.json';
import sellerProfile from '@/features/seller-profile/delivery-contract.json';
import serviceDirectory from '@/features/service-directory/delivery-contract.json';
import twoFactor from '@/features/two-factor/delivery-contract.json';
import { compileRouteRegistry, type RouteDeclaration, type RouteMatch } from '@/lib/page-speed/route-registry';
import type { PageRead, RouteWarmRead } from '@/lib/page-speed/definition';

export type RouteReadLoader = (match: RouteMatch) => readonly (PageRead<unknown> | RouteWarmRead)[];
const readLoaders: Readonly<Partial<Record<string, () => Promise<RouteReadLoader>>>> = Object.freeze({
  'page-demo': async () => {
    const {demoRead, demoRequest} = await import('@/internal/page/reads');
    return ({query}) => [demoRead(demoRequest(query.get('data'), query.get('page')))];
  },
});
const codeLoaders: Readonly<Partial<Record<string, () => Promise<unknown>>>> = Object.freeze({});
const own = <T>(table: Readonly<Partial<Record<string, T>>>, key: string) => Object.hasOwn(table, key) ? table[key] : undefined;
export const routeReadImport = (key: string) => own(readLoaders, key);
export const routeCodeImport = (route: string) => own(codeLoaders, route);

/** Only the internal examples currently have admission fixtures. New approved
 * exact or parameterized routes go here, not in link-specific prefetch rules. */
export const foundationDeclarations: readonly RouteDeclaration[] = [
  ...internalPages.map((page): RouteDeclaration => page.read === 'page-demo'
    ? {route: page.route, mode: 'safe-first-read', read: page.read, query: ['data', 'page']}
    : {route: page.route, mode: 'static'}),
  ...publicPages.map((page): RouteDeclaration => ({route: page.route, mode: 'off'})),
];
type FeatureContract = {route: string; delivery?: string};
const featureContracts: readonly (FeatureContract | readonly FeatureContract[])[] = [auctionExceptions, auditReferences,
  authorizedWork, business, cancellations, cleaning, consent, fitMeasurement, help, identity, inbox, jobChanges,
  listingLifecycle, questions, maintenance, passports, payoutRecipients, inspections, bids, reduction,
  saleWorkspace, sellerProfile, serviceDirectory, twoFactor];
const reviewed = new Set(foundationDeclarations.map(entry => entry.route));
export const matchRoute = compileRouteRegistry([...foundationDeclarations,
  ...featureContracts.flat().filter(({route}) => !reviewed.has(route)).map(({route, delivery}): RouteDeclaration =>
    ({route, mode: delivery === 'on-open' ? 'on-open' : 'off'}))]);
export function admitRoute(match: RouteMatch | null) {
  if (!match) return null;
  const {mode, read, route} = match.entry;
  if (mode === 'static' || (mode === 'safe-first-read' && read && routeReadImport(read))
    || (mode === 'code-only' && routeCodeImport(route))) return match.entry;
  return null;
}
export function foundationLinkFallback(address: string, match = matchRoute) {
  const mode = admitRoute(match(address))?.mode;
  return mode === 'static' || mode === 'safe-first-read';
}
