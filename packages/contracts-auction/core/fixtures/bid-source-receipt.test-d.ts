import type { BidSourceReceipt } from '../index';

type Assert<T extends true> = T;
type Expected = {
  event_id: string;
  auction_id: string;
  sequence: number;
  revision: number;
  kind: 'bid_accepted' | 'outbid';
};
export type SourceReceiptRequiresExactBinding = Assert<
  BidSourceReceipt extends Expected
    ? Expected extends BidSourceReceipt
      ? Exclude<keyof BidSourceReceipt, keyof Expected> extends never ? true : false
      : false
    : false
>;
