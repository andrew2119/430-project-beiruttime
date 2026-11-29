import {describe,expect,it,vi} from 'vitest';
vi.mock('@/features/identity/session',()=>({authenticatedRequest:vi.fn(),useSession:()=>null}));
import {ApiError} from '@/lib/api/client';
import {fill} from '@/features/buy-now/connected-copy';
import {paymentErrorText} from './checkout-payment';
import en from './en.json';
import ar from './ar.json';

describe('a payment that could not start',()=>{
 it('says nothing was charged when no payment was created',()=>{
  const refused=new ApiError(409,'recovery_assignment_missing','support-7');
  expect(paymentErrorText(refused,en)).toBe('We could not start the payment. Nothing was charged.');
  expect(paymentErrorText(refused,ar)).toBe(ar.notStarted);
 });
 it('keeps a plain refusal apart from an outage',()=>{
  expect(paymentErrorText(new ApiError(409,'deadline_elapsed',''),en)).toBe(en.denied);
  expect(paymentErrorText(new ApiError(503,'binding_invalid',''),en)).toBe(en.unavailable);
  expect(paymentErrorText(new Error('offline'),ar)).toBe(ar.unavailable);
 });
 it('repeats how long is left to pay',()=>{
  expect(fill(en.timeLeft,{left:'2 hours'})).toBe('You have 2 hours left to pay.');
 });
});

describe('the payment card wording',()=>{
 it('carries the same keys in English and Arabic',()=>{
  expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
 });
 it('has one demo note and names the amount on the button',()=>{
  expect(en.demo).toBe('This is a demo. No real money moves.');
  expect(fill(en.start,{amount:'226.60 USD'})).toBe('Pay 226.60 USD (simulated)');
  expect(Object.values(en).filter(text=>/demo/i.test(text))).toEqual([en.demo]);
 });
 it('uses no engineering words in either language',()=>{
  expect(Object.values(en).filter(text=>/operation|reconcil|revision|idempoten|ledger|attempt|sandbox|provider|authority/i.test(text))).toEqual([]);
  expect(Object.values(ar).filter(text=>/[a-z]{3,}/i.test(text.replace(/\{\w+\}|Whish Money|OMT Pay|OMT|Whish/g,'')))).toEqual([]);
 });
 // A part refund and a full refund arrive as the same status, so the sentence must hold for both.
 it('does not claim the whole watch price came back',()=>{
  expect(en.refunded).toBe('A refund was made on this payment. Fees are not refundable.');
  expect(ar.refunded).toBe('أُجري استرداد على هذه الدفعة. الرسوم غير قابلة للاسترداد.');
 });
 it('writes the payment clock with Arabic digits in Arabic',()=>{
  expect(ar.clockTerms).toMatch(/٢٤/);
  expect(ar.clockTerms).toMatch(/٤٨/);
  expect(ar.clockTerms).not.toMatch(/[0-9]/);
 });
});
