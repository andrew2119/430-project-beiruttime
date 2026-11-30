import { expect, it } from 'vitest';
import { shownAsWritten } from './seller-words';

it('says the words are as written when the seller typed only the other language', () => {
  expect(shownAsWritten(['Light wear'], 'ar')).toBe(true);
  expect(shownAsWritten(['خدوش خفيفة'], 'en')).toBe(true);
});

it('stays quiet for the page’s own language, a brand name inside it, numbers and empty fields', () => {
  expect(shownAsWritten(['خدوش خفيفة على Seiko'], 'ar')).toBe(false);
  expect(shownAsWritten(['Light wear', '', undefined, null], 'en')).toBe(false);
  expect(shownAsWritten(['2019'], 'ar')).toBe(false);
});
