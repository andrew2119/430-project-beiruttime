import {authenticatedRequest} from '@/features/identity/session';
import {ApiError} from '@/lib/api/client';
import {recipientPath, type Result} from './read';

export type Destination = {operation_id: string; subject_id: string; organization_id: string | null;
 expected_revision: number; method: 'whish' | 'omt'; reference: string};
export type Challenge = {challenge_id: string; expires_at: string; state: 'delivered'};
export type Credentials = {password: string; factor_code: string; wallet_code: string};
type Proof = {proof_id: string; expires_at: string};
const path = '/api/web/v1/identity/v2/payout-recipient-proofs/challenges';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export class ChallengeExpired extends Error {}

function post<T>(url: string, owner: string, body: object) {
 return authenticatedRequest<T>(url, {method: 'POST', accessFingerprint: owner,
  headers: {'Content-Type': 'application/json'}, body: JSON.stringify(body)});
}

function expiry(value: unknown) {
 const time = typeof value === 'string' ? Date.parse(value) : NaN;
 if (!Number.isFinite(time)) throw Error('invalid_deadline');
 if (time <= Date.now()) throw new ChallengeExpired();
}

export async function requestChallenge(owner: string, destination: Destination) {
 if (!owner) throw new ApiError(401, 'unauthorized', '');
 const challenge = await post<Challenge>(path, owner, destination);
 if (challenge.state !== 'delivered' || !uuid.test(challenge.challenge_id)) throw Error('invalid_challenge');
 expiry(challenge.expires_at);
 return challenge;
}

export async function verifyChallenge(owner: string, challenge: Challenge, credentials: Credentials) {
 if (!owner) throw new ApiError(401, 'unauthorized', '');
 expiry(challenge.expires_at);
 if (!uuid.test(challenge.challenge_id)) throw Error('invalid_challenge');
 const proof = await post<Proof>(`${path}/${challenge.challenge_id}/confirm`, owner, credentials);
 if (!uuid.test(proof.proof_id)) throw Error('invalid_proof');
 expiry(proof.expires_at);
 return proof.proof_id;
}

export function recipientWrite(destination: Destination, proofId: string) {
 if (!uuid.test(proofId)) throw Error('invalid_proof');
 return {id: destination.operation_id, body: JSON.stringify({schema_version: 1, ...destination, proof_id: proofId})};
}

export async function submitRecipient(owner: string, organization: string | null,
 operation: ReturnType<typeof recipientWrite>, recover = false) {
 if (!owner) throw new ApiError(401, 'unauthorized', '');
 if (recover) {
  try {
   return await authenticatedRequest<Result>(recipientPath(organization, operation.id), {accessFingerprint: owner});
  } catch (error) {
   if (!(error instanceof ApiError) || error.status !== 404 || error.code !== 'operation_unknown') throw error;
  }
 }
 return authenticatedRequest<Result>(recipientPath(organization), {method: 'POST', accessFingerprint: owner,
  headers: {'Content-Type': 'application/json', 'Idempotency-Key': operation.id}, body: operation.body});
}
