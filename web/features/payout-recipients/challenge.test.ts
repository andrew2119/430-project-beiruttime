import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {ApiError} from '@/lib/api/client';
import {ChallengeExpired, recipientWrite, requestChallenge, submitRecipient, verifyChallenge, type Destination} from './challenge';

const {invoke} = vi.hoisted(() => ({invoke: vi.fn()}));
vi.mock('@/features/identity/session', () => ({authenticatedRequest: invoke}));

const challenge = {challenge_id: '00000000-0000-4000-8000-000000000001', state: 'delivered' as const, expires_at: '2026-12-01T00:05:00Z'};
const destination: Destination = {operation_id: '00000000-0000-4000-8000-000000000002', subject_id: 'seller',
 organization_id: null, expected_revision: 4, method: 'omt', reference: 'synthetic_wallet'};
const proof = {proof_id: '00000000-0000-4000-8000-000000000003', expires_at: challenge.expires_at};
const codes = {password: 'private password', factor_code: '123456', wallet_code: '654321'};

beforeEach(() => {vi.useFakeTimers(); vi.setSystemTime(Date.parse('2026-12-01T00:00:00Z')); invoke.mockReset();});
afterEach(() => vi.useRealTimers());

describe('Wallet confirmation', () => {
 it('saves only the proof for the exact original change', async () => {
  invoke.mockResolvedValueOnce(challenge).mockResolvedValueOnce(proof);
  const delivery = await requestChallenge('seller-scope', destination);
  const proofId = await verifyChallenge('seller-scope', delivery, codes);
  const write = recipientWrite(destination, proofId);
  const saved = {schema_version: 1, state: 'succeeded', revision: 5, operation_id: destination.operation_id};
  invoke.mockResolvedValueOnce(saved);
  await expect(submitRecipient('seller-scope', destination.organization_id, write)).resolves.toEqual(saved);
  expect(invoke.mock.calls[2][1]).toMatchObject({method: 'POST', headers: {'Idempotency-Key': destination.operation_id}, body: write.body});
  expect(invoke.mock.calls[0][1]).toMatchObject({accessFingerprint: 'seller-scope', body: JSON.stringify(destination)});
  expect(JSON.parse(invoke.mock.calls[1][1].body)).toEqual(codes);
  expect(JSON.parse(write.body)).toEqual({...destination, schema_version: 1, proof_id: proof.proof_id});
 });
 it('does not yield a proof when the wallet code is refused', async () => {
  invoke.mockRejectedValueOnce(new ApiError(403, 'denied', ''));
  await expect(verifyChallenge('seller-scope', challenge, codes)).rejects.toMatchObject({status: 403});
  expect(invoke).toHaveBeenCalledTimes(1);
 });
 it('does not submit credentials for an expired challenge', async () => {
  vi.setSystemTime(Date.parse(challenge.expires_at));
  await expect(verifyChallenge('seller-scope', challenge, codes)).rejects.toBeInstanceOf(ChallengeExpired);
  expect(invoke).not.toHaveBeenCalled();
 });
 it('cannot construct a change from an unproven session', async () => {
  await expect(verifyChallenge('', challenge, codes)).rejects.toMatchObject({status: 401});
  expect(invoke).not.toHaveBeenCalled();
  expect(() => recipientWrite(destination, '')).toThrow('invalid_proof');
  await expect(submitRecipient('', null, recipientWrite(destination, proof.proof_id))).rejects.toMatchObject({status: 401});
  expect(invoke).not.toHaveBeenCalled();
 });
 it('recovers a lost response without repeating an accepted change', async () => {
  const original = recipientWrite(destination, proof.proof_id);
  const saved = {schema_version: 1, state: 'succeeded', revision: 5, operation_id: destination.operation_id};
  invoke.mockRejectedValueOnce(new ApiError(503, 'unavailable', '')).mockResolvedValueOnce(saved);
  await expect(submitRecipient('seller-scope', null, original)).rejects.toMatchObject({status: 503});
  await expect(submitRecipient('seller-scope', null, original, true)).resolves.toEqual(saved);
  expect(invoke).toHaveBeenCalledTimes(2);
 });
 it('retries the identical write only on authoritative absence', async () => {
  const original = recipientWrite(destination, proof.proof_id);
  invoke.mockRejectedValueOnce(new ApiError(404, 'http_error', ''));
  await expect(submitRecipient('seller-scope', null, original, true)).rejects.toMatchObject({code: 'http_error'});
  expect(invoke).toHaveBeenCalledTimes(1);
  invoke.mockRejectedValueOnce(new ApiError(404, 'operation_unknown', '')).mockResolvedValueOnce({state: 'succeeded'});
  await expect(submitRecipient('seller-scope', null, original, true)).resolves.toMatchObject({state: 'succeeded'});
  expect(invoke.mock.calls[2][1]).toMatchObject({method: 'POST', headers: {'Idempotency-Key': original.id}, body: original.body});
 });
});
