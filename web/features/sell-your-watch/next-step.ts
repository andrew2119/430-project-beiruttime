import type { Session } from '@contracts/contracts-identity/accounts';

/** What Catalog asks of a grant before a person may sell for that business. */
const SELLING = ['business.stock.write', 'identity.listings.publish'];
/** The one next step for this person, as the words it carries and the address
 * without its language prefix: a guest signs in and comes back here, and
 * everyone signed in goes where their selling continues. */
export function nextStep(session: Session | null) {
  if (!session) return { action: 'signIn', path: '/account?next=%2Fsell' } as const;
  const { roles, organization_grants: grants } = session.principal;
  if (roles.includes('operator')) return { action: 'operations', path: '/operations/dashboard' } as const;
  const businesses = grants?.filter(grant => SELLING.every(permission => grant.permissions.includes(permission))) ?? [];
  if (businesses.length) {
    // One business is named, so a member who also sells privately opens its stock. With several, none is picked for them.
    const query = businesses.length === 1 ? `?organization_id=${encodeURIComponent(businesses[0].organization_id)}` : '';
    return { action: 'stock', path: `/seller/listings${query}` } as const;
  }
  if (roles.includes('private_seller')) return { action: 'listings', path: '/seller/listings' } as const;
  return { action: 'application', path: '/seller/verification' } as const;
}
