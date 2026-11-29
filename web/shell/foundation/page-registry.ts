import enginePages from '@/lib/page-speed/pages.json';
import shellPages from './pages.json';
import auctionExceptions from '@/features/auction-exceptions/delivery-contract.json';
import auditReferences from '@/features/audit-references/delivery-contract.json';
import authorizedWork from '@/features/authorized-work/delivery-contract.json';
import business from '@/features/business/delivery-contract.json';
import cancellations from '@/features/cancellations/delivery-contract.json';
import cleaning from '@/features/cleaning/delivery-contract.json';
import discovery from '@/features/discovery/delivery-contract.json';
import fitMeasurement from '@/features/fit-measurement/delivery-contract.json';
import helpPolicies from '@/features/help-policies/delivery-contract.json';
import identity from '@/features/identity/delivery-contract.json';
import inbox from '@/features/inbox/delivery-contract.json';
import jobChanges from '@/features/job-changes/delivery-contract.json';
import listingLifecycle from '@/features/listing-lifecycle/delivery-contract.json';
import listingQuestions from '@/features/listing-questions/delivery-contract.json';
import passports from '@/features/passports/delivery-contract.json';
import payoutRecipients from '@/features/payout-recipients/delivery-contract.json';
import privateInspection from '@/features/private-inspection/delivery-contract.json';
import reduction from '@/features/reduction/delivery-contract.json';
import sellerProfile from '@/features/seller-profile/delivery-contract.json';
import serviceDirectory from '@/features/service-directory/delivery-contract.json';
import twoFactor from '@/features/two-factor/delivery-contract.json';

export type PageContract = Readonly<{
  route: string;
  file: string;
  view?: string;
  kind: 'static' | 'reads' | 'redirect';
  reason: string;
  content: string;
  read: string;
  proof: string;
}>;

/** Every feature's delivery contract, by its folder; the page table test holds this
 * list equal to the folders that carry a contract, so no page is left out. */
export const FEATURE_CONTRACTS: Readonly<Record<string, unknown>> = Object.freeze({
  'auction-exceptions': auctionExceptions,
  'audit-references': auditReferences,
  'authorized-work': authorizedWork,
  business,
  cancellations,
  cleaning,
  discovery,
  'fit-measurement': fitMeasurement,
  'help-policies': helpPolicies,
  identity,
  inbox,
  'job-changes': jobChanges,
  'listing-lifecycle': listingLifecycle,
  'listing-questions': listingQuestions,
  passports,
  'payout-recipients': payoutRecipients,
  'private-inspection': privateInspection,
  reduction,
  'seller-profile': sellerProfile,
  'service-directory': serviceDirectory,
  'two-factor': twoFactor,
});

const KINDS = new Set(['static', 'reads', 'redirect']);
function contractOf(value: unknown): PageContract {
  const page = value as Partial<Record<keyof PageContract, unknown>>;
  const text = (key: keyof PageContract) => typeof page[key] === 'string';
  if (!page || typeof page !== 'object' || !text('route') || !text('file') || !text('reason') || !text('content') || !text('read') || !text('proof')
    || (page.view !== undefined && !text('view')) || !KINDS.has(page.kind as string)) throw new Error('Invalid page contract');
  return Object.freeze({...page}) as PageContract;
}

/** One table for the engine and the shell: the internal pages, the shell's own pages
 * and every feature contract, as the page-contract check validates them. A route
 * declared twice must be declared the same way. */
function compose(): readonly PageContract[] {
  const table = new Map<string, PageContract>();
  const features = Object.values(FEATURE_CONTRACTS).flatMap(declared => Array.isArray(declared) ? declared : [declared]);
  for (const page of [...enginePages, ...shellPages, ...features].map(contractOf)) {
    const existing = table.get(page.route);
    if (existing && JSON.stringify(existing) !== JSON.stringify(page)) throw new Error('Conflicting page contract');
    table.set(page.route, page);
  }
  return Object.freeze([...table.values()]);
}
export const PAGE_CONTRACTS = compose();
