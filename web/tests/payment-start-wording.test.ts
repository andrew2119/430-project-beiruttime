import { expect, it, vi } from 'vitest';
vi.mock('@/features/identity/session', () => ({ authenticatedRequest: vi.fn(), useSession: () => null }));
import { ApiError } from '@/lib/api/client';
import { paymentErrorText } from '@/features/payments/checkout-payment';
import en from '@/features/payments/en.json';
import ar from '@/features/payments/ar.json';

it('says a payment that could not start charged nothing, in English and Arabic', () => {
  const missing = new ApiError(409, 'recovery_assignment_missing', 'payment-proof');
  expect(paymentErrorText(missing, en)).toBe('We could not start the payment. Nothing was charged.');
  expect(paymentErrorText(missing, ar)).toBe('لم نتمكن من بدء الدفع. لم يُخصم أي مبلغ.');
});

it('keeps the existing wording for other refusals and outages', () => {
  expect(paymentErrorText(new ApiError(409, 'deadline_elapsed', ''), en)).toBe(en.denied);
  expect(paymentErrorText(new ApiError(503, 'binding_invalid', ''), ar)).toBe(ar.unavailable);
  expect(paymentErrorText(new Error('offline'), en)).toBe(en.unavailable);
});
