'use client';
import { createElement, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import type { PrivateApplication, Session } from '@contracts/contracts-identity/accounts';
import type { Locale } from '@/lib/i18n';
import { useSession, useSessionState } from '@/features/identity/session';
import { sellerApplicationRead } from '@/features/identity/reads';
import { usePageRead } from '@/lib/page-speed/read';
import { useLocale } from '@/shell/locale-context';
import { PageLoading } from '@/shell/foundation/page';

/** The pages a person can land on, each named as its sidebar entry names it. */
export const LANDING_PAGES = {
  operations: { path: '/operations/dashboard', name: { en: 'Operations', ar: 'العمليات' } },
  seller: { path: '/seller/dashboard', name: { en: 'Seller workspace', ar: 'لوحة البائع' } },
  buyer: { path: '/buyer', name: { en: 'My buying', ar: 'مشترياتي' } },
  watches: { path: '/watches', name: { en: 'Watches', ar: 'الساعات' } },
} as const satisfies Record<string, { path: string; name: Record<Locale, string> }>;
export type LandingPage = keyof typeof LANDING_PAGES;
/** Where a person lands: the page, and its address without the language prefix. */
export type Landing = { page: LandingPage; path: string };
/** What the one applicant read answered, or that it failed. */
export type ApplicantAnswer = { application: PrivateApplication | null } | 'failed';

const BUSINESS_ROLES = ['dealer', 'brand'];
const at = (page: LandingPage, query = ''): Landing => ({ page, path: LANDING_PAGES[page].path + query });
/** Row 6: a guest's landing, and what a link shows before the session answers. */
export const GUEST_LANDING: Landing = at('watches');

/** The business a dealer or brand member works for: the first one the session already carries. */
function businessOf(session: Session) {
  return session.principal.organization_grants.find(grant => grant.roles.some(role => BUSINESS_ROLES.includes(role)))?.organization_id ?? null;
}
/** Whether this person's landing hangs on the applicant read: only someone
 * signed in who is no operator, business member or approved private seller. */
export function needsApplicantRead(session: Session | null) {
  if (!session) return false;
  const roles = session.principal.roles;
  return !roles.includes('operator') && !roles.some(role => BUSINESS_ROLES.includes(role)) && businessOf(session) == null && !roles.includes('private_seller');
}
/**
 * The landing rule, one row per kind of person:
 * 1. an operator lands on the operations desk;
 * 2. a dealer or brand member lands on the seller workspace for their business;
 * 3. an approved private seller lands on the seller workspace;
 * 4. an applicant whose application is pending or sent back for correction lands on the seller workspace;
 * 5. anyone else signed in, including a rejected or suspended applicant or
 *    someone whose applicant read failed, lands on My buying;
 * 6. a guest lands on Watches.
 * There is no rule for a person who holds several roles: the checks below
 * run in table order, and that order is not a promise and is not tested.
 * Returns null while row 4 or 5 still waits for the applicant read.
 */
export function landingFor(session: Session | null, applicant?: ApplicantAnswer): Landing | null {
  if (!session) return GUEST_LANDING;
  const roles = session.principal.roles;
  if (roles.includes('operator')) return at('operations');
  const business = businessOf(session);
  if (business != null) return at('seller', `?organization_id=${encodeURIComponent(business)}`);
  if (roles.some(role => BUSINESS_ROLES.includes(role))) return at('seller');
  if (roles.includes('private_seller')) return at('seller');
  if (applicant === undefined) return null;
  const status = applicant === 'failed' ? null : applicant.application?.status;
  return status === 'pending' || status === 'correction' ? at('seller') : at('buyer');
}

/** This person's landing, or null while the session or the applicant read is still answering.
 * A session that could not be restored is treated as a guest: Watches opens for everyone. */
export function useLanding(): Landing | null {
  const session = useSession(), state = useSessionState();
  const signedIn = state === 'authenticated' ? session : null;
  const read = needsApplicantRead(signedIn);
  const applicant = usePageRead(read && signedIn ? sellerApplicationRead(signedIn.access_fingerprint) : null);
  if (state === 'restoring' || (state === 'authenticated' && !session)) return null;
  if (!read) return landingFor(signedIn);
  if (applicant.error) return landingFor(signedIn, 'failed');
  return applicant.data === undefined ? null : landingFor(signedIn, applicant.data);
}
/** The address of a landing in the reader's language. */
export const landingHref = (locale: Locale, landing: Landing) => `/${locale}${landing.path}`;
/** The words for a link back to a landing page, named for the page it opens. */
export const backToLanding = (locale: Locale, landing: Landing) => {
  const name = LANDING_PAGES[landing.page].name[locale];
  return locale === 'ar' ? `العودة إلى ${name}` : `Back to ${name.toLowerCase()}`;
};
const WAITING = { en: 'Loading page', ar: 'جارٍ تحميل الصفحة' } as const;

/** The bare address: the shared loading frame while the answer is pending,
 * then the person's landing replaces the address, so Back never returns here. */
export function LandingRedirect() {
  const locale = useLocale(), landing = useLanding(), router = useRouter();
  const target = landing ? landingHref(locale, landing) : null;
  useEffect(() => { if (target) router.replace(target); }, [router, target]);
  return createElement(PageLoading, { label: WAITING[locale] });
}
