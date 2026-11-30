import { describe, expect, it } from 'vitest';
import { nextStep } from './mine';

describe('what a customer care job asks for next', () => {
  it('asks for payment only while the payment time runs', () => {
    expect(nextStep('awaiting_payment', false, false)).toBe('nextPay');
    for (const state of ['awaiting_notification', 'awaiting_payment']) {
      expect(nextStep(state, false, false, undefined, true)).toBe('nextLapsed');
    }
    expect(nextStep('payment_unknown', false, false, undefined, true)).toBe('nextPaymentReview');
  });

  it('leaves a paid or released job as it was', () => {
    expect(nextStep('paid_held', false, false, undefined, true)).toBe('nextBring');
    expect(nextStep('expired_released', false, false, undefined, true)).toBe('nextExpired');
  });
});
