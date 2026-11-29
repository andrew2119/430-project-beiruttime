import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { expect, test as base } from '@playwright/test';
import type { Session } from '@contracts/contracts-identity/accounts';
import type { Role } from '@/registry-types';

/**
 * One signed-in browser session per kind of person, for the browser suite.
 *
 * The local test stack seeds one separate made-up account per kind
 * (services/identity/modules/accounts/fixtures.py registers them, and
 * tests/lanes/L03/connected_demo.py approves the private seller and gives the
 * dealer and brand members their memberships through the real commands). The
 * guest is no one: a fresh browser with no session at all.
 *
 * A spec picks its person with `test.use({ person: 'dealer_member' })` and its
 * `page` is then signed in as that person, through the same gateway sign-in the
 * account page uses, so the session lives in the same HttpOnly cookie a real
 * visit holds. Every test signs in afresh and signs out when it ends, so no
 * session is ever shared between tests or left open on the stack.
 *
 * The sign-in details come from the file BT_PEOPLE_KEY names, which
 * connected_demo.py writes to tests/lanes/L03/artifacts/people.key; they never
 * live in the repository. A signed-in person without that file fails loudly
 * rather than being read as a guest.
 */
export * from './worst-case';

export const PEOPLE = ['guest', 'buyer', 'private_seller', 'applicant', 'dealer_member', 'brand_member', 'operator'] as const;
export type Person = (typeof PEOPLE)[number];
export type SignedInPerson = Exclude<Person, 'guest'>;

/** The role each person lands with; the applicant is still a buyer until approved. */
export const PERSON_ROLE: Record<Person, Role> = {
  guest: 'public',
  buyer: 'buyer',
  private_seller: 'private_seller',
  applicant: 'buyer',
  dealer_member: 'dealer',
  brand_member: 'brand',
  operator: 'operator',
};

const ACCOUNTS = '/api/web/v1/identity/v1/accounts';

type Credentials = { email: string; password: string };

/** Reads one person's sign-in details from the file BT_PEOPLE_KEY names. */
export function credentialsFor(person: SignedInPerson): Credentials {
  const file = process.env.BT_PEOPLE_KEY;
  if (!file) throw new Error(`Signing in as ${person} needs BT_PEOPLE_KEY: the people file the local test stack writes`);
  const people = JSON.parse(readFileSync(file, 'utf8')) as Partial<Record<SignedInPerson, Credentials>>;
  const credentials = people[person];
  if (!credentials?.email.endsWith('.test') || !credentials.password) throw new Error(`${file} has no synthetic sign-in for ${person}`);
  return credentials;
}

/**
 * Proves a session belongs to the person it was opened for: the right made-up
 * address, the role that person lands with, and none of another kind's
 * authority (a buyer or an applicant holds only the buyer role; only a member
 * holds a business grant).
 */
export function expectPerson(session: Session, person: SignedInPerson, email: string) {
  const { roles, organization_grants: grants } = session.principal;
  expect(session.account.email, `${person} signed in as its own account`).toBe(email);
  expect(roles, `${person} lands as ${PERSON_ROLE[person]}`).toContain(PERSON_ROLE[person]);
  if (person === 'buyer' || person === 'applicant') expect(roles, `${person} holds only the buyer role`).toEqual(['buyer']);
  if (person === 'dealer_member' || person === 'brand_member') expect(grants, `${person} belongs to one business`).toHaveLength(1);
  else expect(grants, `${person} belongs to no business`).toEqual([]);
}

export const test = base.extend<{ person: Person }>({
  person: ['guest', { option: true }],

  // Each test's browser starts from its own fresh sign-in, or from nothing for the guest.
  storageState: async ({ person, baseURL, playwright }, provide) => {
    if (person === 'guest') return provide(undefined);
    const credentials = credentialsFor(person);
    const request = await playwright.request.newContext({ baseURL, extraHTTPHeaders: { Origin: new URL(baseURL!).origin } });
    try {
      const response = await request.post(`${ACCOUNTS}/login`, {
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
        data: credentials,
      });
      expect(response.status(), `${person} signs in`).toBe(200);
      expectPerson((await response.json()) as Session, person, credentials.email);
      await provide(await request.storageState());
    } finally {
      await request.dispose();
    }
  },

  // The page restores the session the way a real visit does, and the test ends signed out.
  context: async ({ context, person, baseURL }, provide) => {
    await provide(context);
    if (person === 'guest') return;
    const response = await context.request.post(`${ACCOUNTS}/logout`, {
      headers: { Origin: new URL(baseURL!).origin, 'Content-Type': 'application/json', 'Idempotency-Key': randomUUID() },
      data: {},
    });
    expect([200, 401], `${person} signs out`).toContain(response.status());
  },
});

export { expect };
